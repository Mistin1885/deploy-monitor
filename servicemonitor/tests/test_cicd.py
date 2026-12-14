"""Safety and ordering tests; no Docker daemon or real deployment is touched."""
import importlib.util
from pathlib import Path
import tempfile
import time
import unittest
import os
import sys
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location("cicd", Path(__file__).resolve().parents[1] / "cicd.py")
ci = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ci)
SOURCE = {"revision": "test-dirty", "sha256": "a" * 64}


class PipelineTests(unittest.TestCase):
    def execute(self, fail=None, low_space=False, changed=False, action="deploy"):
        commands = []
        def command(_self, args, monitor=False, monitor_source=False):
            commands.append(args)
            if fail and fail(args):
                raise RuntimeError("simulated failure")
        def capture(args):
            if args[:3] == ["docker", "context", "inspect"]:
                return "unix:///var/run/docker.sock"
            if args[:2] == ["docker", "inspect"]:
                return SOURCE["revision"]
            return ""
        with tempfile.TemporaryDirectory() as tmp, \
             patch.object(ci, "STATE", Path(tmp)), \
             patch.object(ci, "source", side_effect=[SOURCE, {**SOURCE, "sha256": "changed"}] if changed else None, return_value=SOURCE), \
             patch.object(ci, "capture", side_effect=capture), \
             patch.object(ci.Pipeline, "command", command), \
             patch.object(ci.Pipeline, "check_disk", side_effect=RuntimeError("disk full") if low_space else None), \
             patch.dict(ci.os.environ, {"DOCKER_HOST": "unix:///var/run/docker.sock"}):
            pipeline = ci.Pipeline("test", SOURCE)
            result = pipeline.execute(action)
            return result, commands, pipeline.status

    def test_runner_queue_waits_for_request_writer(self):
        import threading
        acquired = threading.Event()
        with tempfile.TemporaryDirectory() as tmp, patch.object(ci, "STATE", Path(tmp)):
            def waiter():
                with ci.lock("queue.lock", wait=True):
                    acquired.set()
            with ci.lock("queue.lock"):
                worker = threading.Thread(target=waiter)
                worker.start()
                self.assertFalse(acquired.wait(0.05))
            worker.join(timeout=2)
            self.assertFalse(worker.is_alive())
            self.assertTrue(acquired.is_set())

    def test_cleanup_is_narrow_and_before_build(self):
        result, commands, status = self.execute()
        self.assertEqual(result, 0)
        self.assertEqual(status["result"], "passed")
        prune = [c for c in commands if "prune" in c]
        self.assertEqual(prune, ci.SAFE_CLEANUP)
        build = commands.index(ci.COMPOSE + ["build"])
        up = commands.index(ci.COMPOSE + ["up", "-d", "--no-build"])
        self.assertLess(commands.index(prune[-1]), build)
        self.assertLess(build, up)
        self.assertGreater(commands.index(["python3", str(ci.D / "verify.py")]), up)
        self.assertFalse(any("down" in c or "volume" in c or "container" in c for c in commands))

    def test_docker_failure_does_not_prune(self):
        result, commands, _ = self.execute(fail=lambda c: c[:2] == ["docker", "info"])
        self.assertEqual(result, 1)
        self.assertFalse(any("prune" in c for c in commands))

    def test_assistant_venv_setup_failure_stops_before_cleanup(self):
        prepare = ["bash", str(ci.D / "assistant" / "test.sh"), "--prepare-only"]
        result, commands, status = self.execute(fail=lambda c: c == prepare)
        self.assertEqual(result, 1)
        self.assertEqual(status["phase"], "preflight")
        self.assertIn(prepare, commands)
        self.assertFalse(any("prune" in c for c in commands))
        self.assertNotIn(ci.COMPOSE + ["build"], commands)

    def test_cleanup_retains_cache_and_honors_space_target(self):
        commands = ci.cleanup_commands(50)
        cache = commands[0]
        self.assertEqual(cache[:3], ["docker", "buildx", "prune"])
        self.assertNotIn("--all", cache)
        self.assertEqual(cache[cache.index("--max-used-space") + 1], str(20 * ci.GIB))
        self.assertEqual(cache[cache.index("--min-free-space") + 1], str(50 * ci.GIB))
        self.assertEqual(commands[1], ["docker", "image", "prune", "--force"])

    def test_low_space_stops_before_build_or_restart(self):
        result, commands, _ = self.execute(low_space=True)
        self.assertEqual(result, 1)
        self.assertNotIn(ci.COMPOSE + ["build"], commands)
        self.assertFalse(any("up" in c for c in commands))

    def test_build_failure_does_not_restart_services(self):
        result, commands, status = self.execute(fail=lambda c: c == ci.COMPOSE + ["build"])
        self.assertEqual(result, 1)
        self.assertEqual(status["phase"], "build")
        self.assertFalse(any("up" in c for c in commands))

    def test_assistant_dependency_failure_stops_before_image_build_or_start(self):
        check = ["bash", str(ci.D / "assistant" / "test.sh")]
        result, commands, status = self.execute(fail=lambda c: c == check)
        self.assertEqual(result, 1)
        self.assertEqual(status['phase'], 'checks')
        self.assertNotIn(ci.COMPOSE + ['build'], commands)
        self.assertNotIn(ci.COMPOSE + ['up', '-d', '--no-build'], commands)

    def test_checkout_change_blocks_deployment(self):
        result, commands, _ = self.execute(changed=True)
        self.assertEqual(result, 1)
        self.assertFalse(any("up" in c for c in commands))

    def test_verification_failure_is_not_success(self):
        result, _, status = self.execute(fail=lambda c: c == ["python3", str(ci.D / "verify.py")])
        self.assertEqual(result, 1)
        self.assertEqual(status["result"], "failed")
        self.assertEqual(status["phase"], "verify")

    def test_network_operations_never_prune_or_build(self):
        for action,script in (("audit-network","network_audit.py"),("migrate-network","network_migration.py")):
            result,commands,status=self.execute(action=action)
            self.assertEqual(result,0)
            self.assertFalse(any("prune" in c or "up" in c or "build" in c for c in commands))
            self.assertTrue(any(str(ci.D / script) in c for c in commands))

    def test_cleanup_only_never_builds(self):
        result, commands, _ = self.execute(action="cleanup")
        self.assertEqual(result, 0)
        self.assertFalse(any("up" in c or "build" in c for c in commands))

    def test_source_change_terminates_running_build(self):
        started = []
        real_popen = ci.subprocess.Popen
        def start(*args, **kwargs):
            child = real_popen(*args, **kwargs)
            started.append(child)
            return child
        with tempfile.TemporaryDirectory() as tmp, patch.object(ci, "STATE", Path(tmp)), \
             patch.object(ci, "source", return_value={**SOURCE, "sha256": "changed"}), \
             patch.object(ci.subprocess, "Popen", side_effect=start):
            pipeline = ci.Pipeline("test", SOURCE)
            with self.assertRaisesRegex(RuntimeError, "cancelling stale build"):
                pipeline.command([sys.executable, "-c", "import time; time.sleep(30)"], monitor_source=True)
            self.assertIsNotNone(started[0].poll())

    def test_request_cannot_supply_commands_or_old_sources(self):
        data = {"id": "20261202T000000Z-1234abcd", "action": "deploy", "source": SOURCE, "created": time.time()}
        with patch.object(ci, "source", return_value=SOURCE):
            ci.validate_request(data)
            for bad in ({**data, "command": "rm"}, {**data, "action": "shell"},
                        {**data, "id": "../escape"}, {**data, "created": 0},
                        {**data, "source": {"revision": "old"}}):
                with self.assertRaises(RuntimeError):
                    ci.validate_request(bad)

    def test_old_runner_cannot_receive_new_cleanup_policy_request(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(ci, "STATE", Path(tmp)):
            ci.write_json(Path(tmp) / "runner.json", {"pid": 123})
            with self.assertRaisesRegex(RuntimeError, "old cleanup policy"):
                ci.request("deploy")
            self.assertFalse((Path(tmp) / "request.json").exists())

    def test_restart_refuses_pending_work_and_unrelated_process(self):
        from types import SimpleNamespace
        args = SimpleNamespace(min_free_gb=40, reserve_gb=5)
        with tempfile.TemporaryDirectory() as tmp, patch.object(ci, "STATE", Path(tmp)), \
             patch.object(ci, "capture", return_value="29"), patch.object(ci.os, "kill") as kill:
            pending = Path(tmp) / "request.json"
            pending.write_text("{}")
            with self.assertRaisesRegex(RuntimeError, "pending/running"):
                ci.restart_runner(args)
            pending.unlink()
            ci.write_json(Path(tmp) / "runner.json", {"pid": os.getpid()})
            with self.assertRaisesRegex(RuntimeError, "not this checkout"):
                ci.restart_runner(args)
            kill.assert_not_called()

    def test_concurrent_pipeline_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(ci, "STATE", Path(tmp)):
            with ci.lock("deploy.lock"):
                with self.assertRaises(RuntimeError):
                    with ci.lock("deploy.lock"):
                        self.fail("Concurrent pipeline acquired lock")

    def test_low_disk_guard_stops_the_running_command(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(ci, "STATE", Path(tmp)):
            pipeline = ci.Pipeline("test", SOURCE)
            marker = Path(tmp) / "pid"
            script = "import os,pathlib,sys,time; pathlib.Path(sys.argv[1]).write_text(str(os.getpid())); time.sleep(30)"
            with patch.object(pipeline, "check_disk", side_effect=[None, RuntimeError("disk full")]):
                with self.assertRaisesRegex(RuntimeError, "disk full"):
                    pipeline.command([sys.executable, "-c", script, str(marker)], monitor=True)
            with self.assertRaises(ProcessLookupError):
                os.kill(int(marker.read_text()), 0)


if __name__ == "__main__":
    unittest.main()

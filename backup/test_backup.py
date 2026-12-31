import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import backup as b


class Platform(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.data = self.root/"custom location"
        self.data.mkdir()
        self.db = self.data/"database.sqlite"
        self.conn = sqlite3.connect(self.db)
        self.addCleanup(self.conn.close)
        self.conn.executescript("PRAGMA journal_mode=WAL; CREATE TABLE t(k); INSERT INTO t VALUES(42);")
        self.items = [self.container("abc", "custom", "/app", self.data),
                      self.container("def", "postgres", "/var/lib/postgresql", self.root/"pg"),
                      self.container("fde", "mongo", "/data/db", self.root/"mg")]
        self.items[0]["Config"]["Env"] = ["CUSTOM_PATH=/app/database.sqlite"]
        self.items[2]["Config"]["Env"] = ["MONGO_INITDB_ROOT_USERNAME=test", "MONGO_INITDB_ROOT_PASSWORD=secret"]
        rules = json.loads(Path(b.__file__).with_name("rules.json").read_text())
        rules.insert(0, dict(match=dict(service="custom"), method="files", sqlite_env=["CUSTOM_PATH"]))
        self.cfg = json.loads(json.dumps(b.template(self.items, rules)))
        self.cfg.update(approved=True, repository=str(self.root/"repo"), work=str(self.root/"work"), min_free_gib=0)
        self.pw = self.root/"password"
        self.pw.write_text("local-test")
        self.pw.chmod(0o600)

    def container(self, cid, image, dest, src):
        src.mkdir(exist_ok=True)
        return dict(Id=cid, Name="/"+image, Image="sha256:"+cid, State=dict(Running=True),
                    Config=dict(Image=image+":latest", Labels={"com.docker.compose.project": "other",
                                                               "com.docker.compose.service": image}),
                    Mounts=[dict(Source=str(src), Destination=dest, RW=True,
                                 Type="bind" if image == "custom" else "volume")])

    def test_platform_projects(self):
        items = []
        rules = json.loads(Path(b.__file__).with_name("rules.json").read_text())
        expected = set()

        def service(project, name, image, mounts):
            base = self.root/project
            base.mkdir(exist_ok=True)
            c = self.container(name+project, image, "/unused", base)
            c["Config"]["Labels"] = {"com.docker.compose."+k: v for k, v in {
                "project": project, "service": name, "project.working_dir": str(base),
                "project.config_files": str(base/"custom.yml"),
                "project.environment_file": str(base/"private.env")}.items()}
            c["Mounts"] = []
            for dest, source in mounts.items():
                path = self.root/source
                path.mkdir(exist_ok=True)
                c["Mounts"].append(dict(Type="volume", Destination=dest, Source=str(path), RW=True))
            items.append(c)
            return c

        for project, files in [("one", ["Dockerfile.gateway", "gateway.conf.template"]),
                               ("two", ["Dockerfile", "deploy/gateway.py", "hub/gateway_status.py"])]:
            for name in files+["custom.yml", "private.env"]:
                path = self.root/project/name
                path.parent.mkdir(exist_ok=True, parents=True)
                path.write_text("never-in-plan")
                expected.add(path)
        service("one", "mongo", "mongo", {"/data/db": "mg"})
        service("one", "core", "deploy-monitor-core",
                {"/config/keys": "keys", "/syncs": "syncs", "/backups": "backups"})
        service("one", "assistant", "deploy-monitor-assistant", {"/data": "assistant"})
        (self.root/"assistant/assistant.sqlite").touch()
        agent = service("one", "periphery", "deploy-monitor-periphery", {"/custom": "agent"})
        agent["Config"]["Env"] = ["PERIPHERY_ROOT_DIRECTORY=/custom"]
        for name in ["managed-storage.json", "release-history", "port-overrides", "keys", "stacks"]:
            (self.root/"agent"/name).touch()
            expected.add(self.root/"agent"/name)
        service("one", "gateway", "deploy-monitor-gateway", {})
        service("two", "gateway", "service-hub-gateway", {"/run/service-hub-status": "socket"})
        service("two", "database", "postgres", {"/var/lib/postgresql/data": "pg"})
        cfg = json.loads(json.dumps(b.template(items, rules)))
        self.assertNotIn("never-in-plan", json.dumps(cfg))
        files, dbs, dumps, _ = b.plan(cfg, items)
        self.assertTrue(expected.issubset(files))
        self.assertEqual(len(dumps), 2)
        self.assertEqual(dbs, [self.root/"assistant/assistant.sqlite"])
        self.assertNotIn(self.root/"socket", files)
        self.assertIn(self.root/"backups", files)
        self.assertEqual(len(b.services(items, cfg["projects"])), 7)
        import runner
        narrowed = json.loads(json.dumps(cfg))
        rows = runner.source_rows(narrowed)
        omitted = {str(self.root/"one/private.env"), str(self.root/"mg")}
        ids = [s["id"] for row in rows for s in row["entries"] if s["path"] not in omitted]
        runner.select_sources(dict(source_ids=ids, accept_partial=True), narrowed, rows, ["one", "two"])
        kept, _, exports, _ = b.plan(narrowed, items)
        self.assertNotIn(self.root/"one/private.env", kept)
        self.assertEqual([rule["method"] for rule, _ in exports.values()], ["postgres"])
        partial = [c for c in items if c["Name"] != "/mongo"]
        with self.assertRaisesRegex(ValueError, "Missing mongo"):
            b.plan(b.template(partial, rules), partial)
        (self.root/"one/private.env").unlink()
        with self.assertRaises(FileNotFoundError):
            b.plan(cfg, items)
        cfg["projects"] = ["two"]
        self.assertFalse(any(p.is_relative_to(self.root/"one") for p in b.plan(cfg, items)[0]))
        items[-1]["Config"]["Labels"]["com.docker.compose.project.working_dir"] = "/changed"
        with self.assertRaisesRegex(ValueError, "Compose paths changed"):
            b.plan(cfg, items)

    def test_platform_rules(self):
        rules = json.loads(Path(b.__file__).with_name("rules.json").read_text())
        cases = [
            ("filebrowser", "other", "/persist", "files"),
            ("web", "other", "/legacy", "files"),
            ("database", "postgres", "/var/lib/postgresql", "postgres"),
            ("database", "postgres", "/var/lib/postgresql/data", "postgres"),
            ("database", "postgres", "/var/run/postgresql", "skip"),
            ("periphery", "other", "/data", "skip"),
            ("periphery", "other", "/custom-root", "subset"),
            ("mongo", "mongo", "/data/db", "mongo"),
            ("gateway", "other", "/run/service-hub-status", "skip"),
            ("core", "other", "/config/keys", "files"),
        ]
        for service, image, dest, method in cases:
            c = self.container("test", image, dest, self.data)
            c["Config"]["Labels"]["com.docker.compose.service"] = service
            c["Config"]["Env"] = ["PERIPHERY_ROOT_DIRECTORY=/custom-root"]
            rule = b.template([c], rules)["mounts"][0]
            self.assertEqual(rule["method"], method, dest)
            if service == "filebrowser":
                self.assertEqual(rule["sqlite_env"], ["FILEBROWSER_DATABASE_PATH"])

    def test_no_raw_database(self):
        (self.data/"PG_VERSION").touch()
        with self.assertRaises(ValueError):
            b.plan(self.cfg, self.items)

    def test_plan_and_online_wal_copy(self):
        files, databases, dumps, info = b.plan(self.cfg, self.items)
        self.assertEqual(files, [self.data])
        self.assertEqual(databases, [self.db])
        self.assertEqual(set(dumps), {"def", "fde"})
        self.assertNotIn("secret", json.dumps(info))
        b.sqlite_copy(self.db, self.root/"copy")
        with b.closing(sqlite3.connect(self.root/"copy")) as copy:
            self.assertEqual(copy.execute("select k from t").fetchone(), (42,))

    def test_drift_and_overlap(self):
        with self.assertRaises(ValueError):
            b.plan(self.cfg, self.items[:-1])
        with self.assertRaises(ValueError):
            b.destination(self.cfg, str(self.data/"backup"), [self.data])
        self.cfg["extra"] = [str(self.root)]
        with self.assertRaises(ValueError):
            b.plan(self.cfg, self.items)

    def test_wrong_disk(self):
        self.cfg["mount"] = str(self.data)
        with self.assertRaises(ValueError):
            b.destination(self.cfg, str(self.data/"backup"), [])

    def test_stopped_db(self):
        for db in self.items[1:]:
            for state in (dict(Running=False), dict(Running=True, Paused=True),
                          dict(Running=True, Restarting=True)):
                with self.subTest(db=db["Name"], state=state):
                    db["State"] = state
                    files, _, dumps, _ = b.plan(self.cfg, self.items, for_policy=True)
                    self.assertIn(db["Id"], dumps)
                    self.assertNotIn(Path(db["Mounts"][0]["Source"]), files)
                    with self.assertRaisesRegex(ValueError, "DB unavailable"):
                        self.scheduled()
                    self.assertEqual(self.calls, [])
            db["State"] = {"Running": True}

    def test_policy_still_rejects_raw_database_overlap(self):
        self.items[1]["State"]["Running"] = False
        self.cfg["extra"] = [str(self.root)]
        with self.assertRaisesRegex(ValueError, "Raw live DB overlap"):
            b.plan(self.cfg, self.items, for_policy=True)

    def scheduled(self, fail=""):
        self.calls = []
        def run(cmd, **kw):
            self.assertNotIn("secret", str(cmd))
            if cmd[0] == "docker":
                self.assertEqual(cmd[3], "exec")
                kw["stdout"].write(b"fake dump")
                action = "dump"
            else:
                action = cmd[3]
                if action == "snapshots":
                    self.calls.append(action)
                    return subprocess.CompletedProcess(cmd, 0, '[{"id":"parent","time":"2026"}]')
                if action == "backup":
                    self.assertIn("--parent", cmd)
                    stage = self.root/"work/current"
                    self.assertNotIn("secret", (stage/"manifest.json").read_text())
                    self.assertEqual(len(json.loads((stage/"manifest.json").read_text())["exports"]), 3)
                    self.assertIn(str(self.db)+"-wal", cmd)
                if action == "forget":
                    self.assertIn("dm-platform", cmd)
                    self.assertIn("--prune", cmd)
            self.calls.append(action)
            if action == fail:
                raise subprocess.CalledProcessError(3, cmd)
            return subprocess.CompletedProcess(cmd, 0, '{"snapshot_id":"abcd1234"}')
        config = self.root/"config.json"
        config.write_text(json.dumps(self.cfg))
        with patch.object(b, "containers", return_value=self.items), patch.object(b.sp, "run", run), \
                patch.dict(os.environ, RESTIC_PASSWORD_FILE=str(self.pw)), \
                patch("sys.argv", ["backup.py", "scheduled", "-c", str(config), "--prune"]):
            b.main()

    def test_success(self):
        self.scheduled()
        self.assertEqual(self.calls, ["cat", "dump", "dump", "snapshots", "backup", "tag", "check", "forget"])

    def test_no_expiration_on_failure(self):
        for step in ("dump", "backup", "tag", "check"):
            with self.assertRaises(subprocess.CalledProcessError):
                self.scheduled(step)
            self.assertNotIn("forget", self.calls)
            self.assertFalse((self.root/"work/current").exists())


if __name__ == "__main__":
    unittest.main()

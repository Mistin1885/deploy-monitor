import json
import fcntl
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import runner as r


class Agent(unittest.TestCase):
    def setUp(self):
        td = tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)
        self.root = Path(td.name)
        state = patch.object(r, "STATE", self.root/"private")
        state.start()
        self.addCleanup(state.stop)
        r.STATE.mkdir()
        measure = patch.object(r, "usage", return_value=0)
        measure.start()
        self.addCleanup(measure.stop)
        self.agent = r.Runner()
        self.conn = dict(account="a"*32,bucket="demo-vault",prefix="dept/services",
                         access="fake-access",secret="fake-secret",password="test-only-password")
        self.rows = [dict(id="c"*64,hostname="previous-host",time="2026-01-01",paths=["/app"],tags=["dm-original"]),
                     dict(id="d"*64,hostname="old",time="2026-01-02",tags=["dm-original-pending"])]
        self.items = []
        for name in ["demo","other"]:
            path = self.root/name
            path.mkdir()
            self.items.append(dict(Name="/"+name, Id=name, Image="fake",Config=dict(Image="app",Labels={
                "com.docker.compose.project":name,"com.docker.compose.service":"web"}),
                Mounts=[dict(Source=str(path),Destination="/uploads",RW=True,Type="bind")]))
        self.agent.data.update(connection=self.conn, revision="rev")

    def test_recovery_without_source_docker(self):
        with patch.object(r.backup, "containers", side_effect=AssertionError), \
                patch.object(r,"command",return_value=json.dumps(self.rows).encode()) as cmd:
            self.agent.job("connect",self.conn,None)
            status = self.agent.status()
            self.assertEqual(len(status["snapshots"]),1)
            self.assertEqual(status["snapshots"][0]["host"],"previous-host")
            for k in ("access","secret","password"):
                self.assertNotIn(self.conn[k],json.dumps(status))
            with self.assertRaises(r.Invalid):
                self.agent.dispatch(dict(op="restore",revision=status["revision"],id="d"*64))
            cmd.side_effect = [json.dumps(self.rows).encode(), b'{"total_size":2}', b'']
            with patch.object(r.shutil,"disk_usage") as disk:
                disk.return_value.free = 10*1024**3
                self.agent.job("restore",self.conn,"c"*64)
            args = cmd.call_args.args[1]
            self.assertEqual(args[:3],["restore","c"*64,"--target"])
            self.assertTrue(Path(args[3]).is_relative_to(r.STATE/"restores"))
            self.assertEqual(args[-1],"--verify")
            self.assertEqual(self.agent.status()["job"]["status"],"Succeeded")

    def test_restore_space_guard(self):
        with patch.object(r, "command", return_value=b'{"total_size": 1024}'), patch.object(r.shutil, "disk_usage") as disk:
            disk.return_value.free = 500
            with self.assertRaisesRegex(r.Invalid, "Insufficient"):
                r.restore_target(self.conn, "c"*64)
            self.assertFalse((r.STATE/"restores").exists())

    def test_invalid_destination(self):
        self.assertEqual(r.repo(self.conn),"s3:https://"+"a"*32+".r2.cloudflarestorage.com/demo-vault/dept/services")
        for field, value in [("account","example.org"),("prefix","../other"),("bucket","bad/path"),("password","")]:
            with self.assertRaises(r.Invalid):
                r.connection(dict(self.conn,op="connect",**{field:value}))

    def test_shared_and_partial_selection(self):
        extra = self.root/"extra"
        extra.mkdir()
        mounts = self.items[0]["Mounts"]
        mounts.extend([dict(mounts[0], Destination="/shared"),
                       dict(mounts[0], Source=str(extra), Destination="/extra")])
        with patch.object(r.backup, "containers", return_value=self.items):
            data = self.agent.dispatch(dict(op="discover"))
            self.assertTrue(data["source_selection"])
            entries = {e["path"]:e for e in next(row for row in data["rows"]
                       if row["name"] == "demo")["entries"]}
            self.assertEqual(len(entries[str(self.root/"demo")]["mounts"]), 2)
            req = dict(op="scope", revision="rev", inventory=data["inventory"], projects=["demo"],
                       source_ids=[entries[str(extra)]["id"]], hours=0,
                       keep=dict(daily=1, weekly=1, monthly=1))
            with self.assertRaisesRegex(r.Invalid, "recovery risk"):
                self.agent.dispatch(req)
            req["accept_partial"] = True
            with self.assertRaisesRegex(r.Invalid, "Invalid source"):
                self.agent.dispatch(dict(req, source_ids=["invented"]))
            cfg, _ = r.policy(req)
            files, _, _, manifest = r.backup.plan(cfg, self.items)
            self.assertEqual(files, [extra])
            self.assertEqual(sum(m["method"]=="skip" for m in manifest), 2)
            self.agent.dispatch(req)
            self.assertEqual(r.Runner().status()["source_ids"], req["source_ids"])

    def test_nested_exclusion(self):
        child = self.root/"demo"/"private"
        child.mkdir()
        mounts = self.items[0]["Mounts"]
        mounts.append(dict(mounts[0], Source=str(child), Destination="/private"))
        with patch.object(r.backup, "containers", return_value=self.items):
            data = self.agent.dispatch(dict(op="discover"))
            parent = next(e for row in data["rows"] for e in row["entries"]
                          if e["path"] == str(child.parent))
            with self.assertRaisesRegex(r.Invalid, "overlaps"):
                r.policy(dict(inventory=data["inventory"], projects=["demo"],
                              source_ids=[parent["id"]], accept_partial=True, hours=0,
                              keep=dict(daily=1, weekly=1, monthly=1)))

    def test_scope_and_schedule(self):
        with patch.object(r.backup,"containers",return_value=self.items):
            data = self.agent.dispatch(dict(op="discover"))
            req = dict(op="scope",revision="rev",inventory=data["inventory"],projects=["demo"],
                       hours=4,keep=dict(daily=10,weekly=3,monthly=2))
            result = self.agent.dispatch(req)
            self.assertEqual(result["projects"],["demo"])
            self.assertEqual(result["keep"]["daily"],10)
            self.assertEqual(r.Runner().status()["hours"],4)
            with self.assertRaises(r.Invalid):
                self.agent.dispatch(req)
            self.agent.data["due"]=1
            with patch.object(r.threading.Thread,"start") as start:
                self.agent.tick()
                self.agent.tick()
                start.assert_called_once()
                self.assertEqual(self.agent.status()["job"]["op"], "scheduled")

    def test_scope_drift_and_overlap(self):
        with patch.object(r.backup,"containers",return_value=self.items):
            req=dict(projects=["demo"],inventory=r.fingerprint(r.discover()[1]),hours=0,
                     keep=dict(daily=1,weekly=1,monthly=1))
            self.items[1]["Mounts"][0]["Source"]=str(self.root/"demo")
            with self.assertRaisesRegex(r.Invalid,"changed"):
                r.policy(req)
            req["inventory"]=r.fingerprint(r.discover()[1])
            with self.assertRaisesRegex(r.Invalid,"Overlapping"):
                r.policy(req)

    def test_connection_failure_preserves_settings(self):
        with patch.object(r,"command",side_effect=r.Invalid("Check keys")):
            self.agent.job("connect",dict(self.conn,bucket="wrong"),None)
        self.assertEqual(self.agent.status()["target"]["bucket"],"demo-vault")
        self.assertEqual(self.agent.status()["job"]["status"],"Failed")

    def test_probe_does_not_save_credentials_or_change_policy(self):
        req = dict(self.conn, op="test")
        req.pop("password")
        self.agent.data.update(hours=4, due=100, policy={"projects":["demo"]})
        before = json.dumps(self.agent.data)
        self.agent.save()
        previous = self.agent.path.read_bytes()
        for listing, expected in [
            ("<KeyCount>0</KeyCount><IsTruncated>false</IsTruncated>", "empty"),
            ("<KeyCount>0</KeyCount><IsTruncated>true</IsTruncated>", "occupied"),
            ("<Contents><Key>dept/services/config</Key></Contents>", "occupied"),
            ("<Contents><Key>dept/services/config</Key></Contents>"
             "<CommonPrefixes><Prefix>dept/services/keys/</Prefix></CommonPrefixes>", "existing"),
            ("<CommonPrefixes><Prefix>dept/services/other/</Prefix></CommonPrefixes>", "occupied"),
        ]:
            xml = ('<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
                   '<Name>demo-vault</Name><Prefix>dept/services/</Prefix>'
                   + listing + '</ListBucketResult>200')
            with patch.object(r.subprocess, "run", return_value=r.subprocess.CompletedProcess(
                    [], 0, xml.encode())) as run:
                self.assertEqual(self.agent.dispatch(req), {"folder":expected})
                args = run.call_args.args[0]
                self.assertIn("prefix=dept%2Fservices%2F", args[-1])
                self.assertNotIn(req["secret"], str(args))
                self.assertNotIn(req["access"], str(args))
                self.assertNotIn("--location", args)
                self.assertEqual(run.call_count, 1)
        self.assertEqual(before, json.dumps(self.agent.data))
        self.assertEqual(previous, self.agent.path.read_bytes())

    def test_probe_errors_are_not_empty_folders(self):
        for body in [b"fake-secret403", b"404", b"500", b"broken200", b"<Error/>200"]:
            with patch.object(r.subprocess, "run", return_value=r.subprocess.CompletedProcess(
                    [], 0, body)), self.assertRaises(r.Invalid) as error:
                self.agent.dispatch(dict(self.conn, op="test"))
            self.assertNotIn("fake-secret", str(error.exception))
        with patch.object(r.subprocess, "run") as run:
            for field, bad in [("account","untrusted.host"),("prefix","../escape"),("secret",'x"\nurl=x')]:
                with self.assertRaises(r.Invalid):
                    self.agent.dispatch(dict(self.conn, op="test", **{field:bad}))
            run.assert_not_called()

    def test_init_rechecks_folder_before_write(self):
        for result in ("existing", "occupied"):
            with patch.object(r, "probe", return_value=result), patch.object(r, "command") as cmd:
                self.agent.job("init", self.conn, None)
                cmd.assert_not_called()
                self.assertEqual(self.agent.status()["job"]["status"], "Failed")
        with patch.object(r, "probe", return_value="empty"), patch.object(r, "command", return_value=b"[]") as cmd:
            self.agent.job("init", self.conn, None)
            self.assertEqual(cmd.call_args_list[0].args[1], ["init","--repository-version","2"])
            self.assertEqual(self.agent.status()["job"]["status"], "Succeeded")

    def test_local_policy_survives_restart_and_first_connection(self):
        self.agent.data.pop("connection")
        with patch.object(r.backup, "containers", return_value=self.items), patch.object(r, "command") as cmd:
            data = self.agent.dispatch(dict(op="discover"))
            req = dict(op="scope", revision="rev", inventory=data["inventory"], projects=["demo"],
                       hours=12, keep=dict(daily=14, weekly=4, monthly=3))
            saved = self.agent.dispatch(req)
            self.assertTrue(saved["local_policy"])
            self.assertFalse(saved["target"])
            self.assertEqual(saved["due"], 0)
            agent = r.Runner()
            self.assertEqual(agent.status(), saved)
            self.assertNotIn("repository", agent.data["policy"])
            for op in ("run", "scheduled", "check", "list", "restore"):
                with self.assertRaisesRegex(r.Invalid, "Connect a repository"):
                    agent.dispatch(dict(op=op, revision=saved["revision"]))
            agent.tick()
            cmd.assert_not_called()
            cmd.return_value = b"[]"
            agent.job("connect", self.conn, None)
            status = r.Runner().status()
            for key in ("projects", "source_ids", "keep", "hours", "due"):
                self.assertEqual(status[key], saved[key])
            self.assertEqual(status["keep"]["weekly"], 4)
            self.assertEqual(status["hours"], 12)
            with patch.object(r.time, "time", return_value=100):
                active = agent.dispatch(dict(req, revision=status["revision"]))
            self.assertEqual(active["due"], 100 + 12*3600)

    def test_reconnect_and_switch_destination(self):
        self.agent.data.update(policy={"projects":["demo"],"repository":"legacy"}, hours=4, due=12345)
        with patch.object(r, "command", return_value=b"[]") as cmd:
            self.agent.job("run", self.conn, None)
            self.assertEqual(cmd.call_args_list[0].args[2]["repository"], r.repo(self.conn))
            self.agent.job("connect", dict(self.conn, secret="rotated"), None)
            self.assertEqual(self.agent.status()["due"], 12345)
            new = dict(self.conn, prefix="different")
            self.agent.job("connect", new, None)
            restarted = r.Runner()
            self.assertEqual(restarted.status()["due"], 0)
            self.assertEqual(restarted.status()["hours"], 4)
            self.assertEqual(restarted.status()["projects"], ["demo"])
            cmd.reset_mock()
            restarted.job("run", new, None)
            self.assertEqual(cmd.call_args_list[0].args[2]["repository"], r.repo(new))
            self.assertNotIn("repository", restarted.data["policy"])
            with patch.object(r, "probe", return_value="empty"):
                restarted.job("init", self.conn, None)
            self.assertEqual(restarted.status()["projects"], ["demo"])
            self.assertEqual(restarted.status()["due"], 0)

    def test_install_lock_blocks_mutations_and_defers_schedule(self):
        self.agent.data.update(policy={"projects":["demo"]}, hours=4, due=1)
        fd = os.open(r.STATE, os.O_RDONLY | os.O_DIRECTORY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            with patch.object(r.threading.Thread, "start") as start:
                self.agent.tick()
                self.assertEqual(self.agent.dispatch({"op":"status"})["due"], 1)
                with self.assertRaisesRegex(r.Invalid, "updating"):
                    self.agent.dispatch(dict(op="run", revision="rev"))
                start.assert_not_called()
        finally:
            os.close(fd)
        with patch.object(r.threading.Thread, "start") as start:
            self.agent.tick()
            start.assert_called_once()

    def test_stopped_database_local_policy_and_recovery(self):
        self.agent.data.pop("connection")
        db = self.items[0]
        db["Config"]["Image"] = "postgres:18-bookworm"
        db["Config"]["Labels"]["com.docker.compose.service"] = "database"
        db["Mounts"][0]["Destination"] = "/var/lib/postgresql"
        db["State"] = {"Running": False}
        with patch.object(r.backup, "containers", return_value=self.items), patch.object(r, "command") as cmd:
            data = self.agent.dispatch({"op":"discover"})
            entry = next(row for row in data["rows"] if row["name"] == "demo")["entries"][0]
            self.assertNotIn("db_running", entry["mounts"][0])
            self.assertFalse(entry["blocked"])
            req = dict(op="scope", revision="rev", inventory=data["inventory"], projects=["demo"],
                       source_ids=[entry["id"]], hours=12, keep=dict(daily=14,weekly=4,monthly=3))
            self.agent.dispatch(req)
            restarted = r.Runner()
            self.assertEqual(restarted.status()["source_ids"], req["source_ids"])
            self.assertEqual(restarted.status()["hours"], 12)
            self.assertEqual(restarted.status()["due"], 0)
            self.assertFalse(restarted.status()["target"])
            cfg = restarted.data["policy"]
            self.assertNotIn("db_running", json.dumps(cfg))
            with self.assertRaisesRegex(ValueError, "DB unavailable: demo/database"):
                r.backup.plan(cfg, self.items)
            restarted.data["connection"] = self.conn
            active = restarted.dispatch(dict(req, revision=restarted.status()["revision"]))
            self.assertGreater(active["due"], 0)
            db["State"]["Running"] = True
            fresh = restarted.dispatch({"op":"discover"})
            self.assertEqual(fresh["inventory"], data["inventory"])
            files, _, dumps, _ = r.backup.plan(cfg, self.items)
            self.assertEqual(files, [])
            self.assertIn(db["Id"], dumps)
            cmd.assert_not_called()

    def test_db_error_reports_only_known_service(self):
        result = r.subprocess.CompletedProcess([], 1, b"", b"fake-secret\nBackup failed: DB unavailable: demo/database\n")
        cfg = {"mounts":[{"mount":["demo","database"]}]}
        with patch.object(r.subprocess, "run", return_value=result):
            with self.assertRaisesRegex(r.Invalid, "Database not running: demo/database") as error:
                r.command(self.conn, ["scheduled"], cfg)
            self.assertNotIn("fake-secret", str(error.exception))

    def test_shared_bootstrap_database(self):
        old, live = self.items
        for db in self.items:
            db["Mounts"][0].update(Source=str(self.root/"demo"), Destination="/var/lib/postgresql")
            db["Config"].update(Image="postgres:18" if db is old else "team/database-build:r5",
                                Env=["PG_MAJOR=18", "PGDATA=/var/lib/postgresql/18/docker"])
            db["State"] = {"Running": db is live}
        with patch.object(r.backup, "containers", return_value=self.items):
            req = dict(projects=["demo", "other"], inventory=r.fingerprint(r.discover()[1]),
                       hours=24, keep=dict(daily=7, weekly=4, monthly=3))
            cfg, _ = r.policy(req)
            files, _, dumps, manifest = r.backup.plan(cfg, self.items)
            self.assertEqual(files, [])
            self.assertEqual(list(dumps), [live["Id"]])
            self.assertEqual([m["export_container"] for m in manifest], [live["Id"]]*2)
            only_live, _ = r.policy(dict(req, projects=["other"]))
            self.assertEqual(list(r.backup.plan(only_live, self.items)[2]), [live["Id"]])
            only_old, _ = r.policy(dict(req, projects=["demo"]))
            with self.assertRaisesRegex(ValueError, "DB unavailable"):
                r.backup.plan(only_old, self.items)
            old["State"]["Running"] = True
            with self.assertRaisesRegex(r.Invalid, "Database mount conflict"):
                r.policy(req)
            with self.assertRaisesRegex(ValueError, "Database mount conflict"):
                r.backup.plan(only_live, self.items)
            old["State"]["Running"] = False
            old["Config"]["Env"][-1] = "PGDATA=/var/lib/postgresql/17/docker"
            with self.assertRaisesRegex(ValueError, "Database mount conflict"):
                r.backup.plan(cfg, self.items)

    def test_retagged_pg18_old_file_rule_not_copied(self):
        db = self.items[0]
        db["Mounts"][0]["Destination"] = "/var/lib/postgresql"
        data = self.root/"demo/18/docker"
        data.mkdir(parents=True)
        (data/"PG_VERSION").touch()
        with patch.object(r.backup, "containers", return_value=self.items):
            cfg = r.discover()[1]
            with self.assertRaisesRegex(ValueError, "Live database requires export"):
                r.backup.plan(cfg, self.items)

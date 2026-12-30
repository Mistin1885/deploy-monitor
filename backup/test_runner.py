import json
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
            cfg, _ = r.policy(req, self.conn)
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
                              keep=dict(daily=1, weekly=1, monthly=1)), self.conn)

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
                r.policy(req,self.conn)
            req["inventory"]=r.fingerprint(r.discover()[1])
            with self.assertRaisesRegex(r.Invalid,"Overlapping"):
                r.policy(req,self.conn)

    def test_connection_failure_preserves_settings(self):
        with patch.object(r,"command",side_effect=r.Invalid("Check keys")):
            self.agent.job("connect",dict(self.conn,bucket="wrong"),None)
        self.assertEqual(self.agent.status()["target"]["bucket"],"demo-vault")
        self.assertEqual(self.agent.status()["job"]["status"],"Failed")

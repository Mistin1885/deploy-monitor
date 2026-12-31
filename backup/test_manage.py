import json
import socket
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import xml.etree.ElementTree as ET

import runner as r


class Manage(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        state = patch.object(r, "STATE", Path(tmp.name))
        state.start()
        self.addCleanup(state.stop)
        self.agent = r.Runner()
        self.conn = dict(account="a"*32, bucket="test-store", prefix="dept/repo")
        self.agent.data.update(connection=self.conn, revision="v", armed=True, policy=dict(name="platform"))
        self.rows = [dict(id=str(i)*64, host=socket.gethostname(), tags=["dm-platform"],
                          time=f"2026-12-0{i}T00:00:00Z") for i in range(6,0,-1)]
        self.agent.rows = self.rows[:]

    def test_confirm_and_protect(self):
        a, c = self.rows[-1]["id"], self.rows[0]["id"]
        with patch.object(r, "snapshots", return_value=self.rows), patch.object(r, "command"), \
                patch.object(r, "restore_target", return_value=Path("/isolated")):
            self.agent.actor = "admin_1"
            self.agent.job("restore", self.conn, a)
        recovered = r.Runner()
        self.assertEqual(recovered.status()["pins"], [c])
        self.assertEqual(recovered.status()["history"][0]["actor"], "admin_1")
        self.assertEqual(recovered.status()["history"][0]["recovery"], c)
        recovered.rows = self.rows
        req = dict(op="delete", ids=[a], revision="v", actor="admin_2")
        for bad in [{}, dict(confirm="Confirm"), dict(confirm="confirm",ids=[c]),
                    dict(confirm="confirm",ids=[a,a]), dict(confirm="confirm",revision="old")]:
            with self.assertRaises(r.Invalid):
                recovered.dispatch({**req, **bad})
        recovered.dispatch(dict(op="release", id=c, confirm="confirm", revision="v", actor="admin_2"))
        self.assertFalse(recovered.pins())
        self.assertEqual(recovered.status()["history"][0]["actor"], "admin_2")

    def test_budget_bounds_and_events(self):
        self.agent.data.pop("connection")
        for change in [dict(gb=True),dict(gb=0),dict(gb=1.5),dict(maximum=3),dict(minimum=0)]:
            with self.assertRaises(r.Invalid):
                self.agent.dispatch(dict(op="budget",revision="v",settings={**r.BUDGET, **change}))
        status = self.agent.dispatch(dict(op="budget",revision="v",settings=dict(r.BUDGET,gb=9)))
        self.assertFalse(status["armed"])
        self.assertEqual(r.Runner().status()["budget"]["gb"], 9)
        with patch.object(r,"usage",side_effect=[8*r.GB,8*r.GB,10*r.GB,10*r.GB]):
            for _ in range(4):
                self.agent.measure(self.conn)
        events = self.agent.dispatch({"op":"events"})["events"]
        self.assertEqual(len(events),2)
        self.agent.dispatch(dict(op="ack",id=events[0]["id"]))
        self.assertEqual(len(r.Runner().dispatch({"op":"events"})["events"]),1)

    def test_budget_deletions_scoped_bounded(self):
        self.agent.pins().append(self.rows[-1]["id"])
        self.agent.rows += [dict(self.rows[-1], id="a"*64, host="remote"),
                            dict(self.rows[-1], id="b"*64, tags=["dm-other"])]
        with patch.object(r, "usage", return_value=12*r.GB), patch.object(r, "command") as cmd, \
                patch.object(r, "snapshots", side_effect=lambda _:self.agent.rows):
            note = self.agent.maintain(self.conn, self.agent.data["policy"], r.GB, False)
            self.assertIn("exceeds",note)
            self.assertEqual([c.args[1] for c in cmd.call_args_list if c.args[1][0]=="forget"],
                             [["forget","2"*64],["forget","3"*64]])
            self.assertEqual(sum(c.args[1]==["prune"] for c in cmd.call_args_list),2)

    def test_no_cleanup_on_failed_check(self):
        with patch.object(r, "usage", return_value=12*r.GB), patch.object(r, "command", side_effect=[b"",r.Invalid("bad")]) as cmd:
            self.agent.job("scheduled",self.conn,None)
            self.assertEqual(self.agent.status()["job"]["status"], "Failed")
            self.assertEqual([c.args[1] for c in cmd.call_args_list], [["run"],["check"]])

    def test_usage_pagination(self):
        page = ET.fromstring("<ListBucketResult><KeyCount>1</KeyCount><Contents><Key>dept/repo/a</Key><Size>12</Size></Contents><IsTruncated>true</IsTruncated><NextContinuationToken>+/</NextContinuationToken></ListBucketResult>")
        last = ET.fromstring("<ListBucketResult><KeyCount>0</KeyCount><IsTruncated>false</IsTruncated></ListBucketResult>")
        with patch.object(r, "listing", side_effect=[page,last]) as listing:
            self.assertEqual(r.usage(self.conn),12)
            self.assertIn("%2B%2F",listing.call_args.args[1])
        with patch.object(r, "listing", return_value=page), self.assertRaises(r.Invalid):
            r.usage(self.conn)

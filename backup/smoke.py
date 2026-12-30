"""Real restic integration with synthetic mount metadata, no Docker or network."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
from unittest.mock import patch

import backup
import runner


def main():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp).resolve()
        data = root/"files"
        data.mkdir()
        password = root/"test.key"
        password.write_text(os.urandom(32).hex())
        password.chmod(0o600)
        repo = str(root/"test.repo")
        db = data/"test.sqlite"
        with backup.closing(sqlite3.connect(db)) as conn:
            conn.executescript("CREATE TABLE t(k); INSERT INTO t VALUES(7);")
        items = [dict(Name="/demo", Id="abc", Image="local", Config={"Image": "demo"},
                      Mounts=[dict(Type="bind", Source=str(data), Destination="/demo", RW=True)])]
        omitted = root/"excluded"
        omitted.mkdir()
        (omitted/"private").write_text("must not appear")
        items[0]["Mounts"].append(dict(Type="bind", Source=str(omitted), Destination="/other", RW=True))
        cfg = backup.template(items, [{"match": {}, "method": "files", "sqlite": [db.name]}])
        rows = runner.source_rows(cfg)
        ids = [s["id"] for s in rows[0]["entries"] if s["path"] == str(data)]
        runner.select_sources(dict(source_ids=ids, accept_partial=True), cfg, rows, cfg["projects"])
        cfg.update(approved=True, repository=repo, work=str(root/"work"), min_free_gib=0)
        config = root/"test.json"
        config.write_text(json.dumps(cfg))

        def invoke(action):
            with patch("sys.argv", ["backup.py", action, "-c", str(config), "--prune"]):
                backup.main()

        with patch.dict(os.environ, {"RESTIC_PASSWORD_FILE": str(password),
                                     "RESTIC_CACHE_DIR": str(root/"cache"), "PATH": os.environ["PATH"],
                                     "HOME": tmp}, clear=True), patch.object(backup, "containers", return_value=items):
            invoke("init")
            for action in ("run", "scheduled"):
                (data/"marker").write_text(action)
                invoke(action)
            restic = ["restic", "-r", repo]
            shots = json.loads(subprocess.check_output(restic+["snapshots", "--json", "--tag", "dm-platform"]))
            backup.require(len(shots) == 2, "Expected two successful snapshots")
            versions = set()
            for snap in shots:
                out = root/snap["id"]
                # Restore the complete test fixture without chown of shared ancestors
                # such as /tmp in unprivileged user namespaces.
                target = out/root.relative_to("/")
                subprocess.run(restic+["restore", snap["id"]+":"+str(root),
                                       "--verify", "--target", str(target)], check=True)
                backup.require(not (target/"excluded").exists(), "Excluded source restored")
                restored = out/data.relative_to("/")
                backup.require(not (restored/db.name).exists(), "Raw SQLite file included")
                versions.add((restored/"marker").read_text())
                stage = out/root.relative_to("/")/"work/current"
                with backup.closing(sqlite3.connect((stage/"sqlite-0.db").as_uri()+"?mode=ro", uri=True)) as conn:
                    backup.require(conn.execute("SELECT k FROM t").fetchone() == (7,), "SQLite mismatch")
            backup.require(versions == {"run", "scheduled"}, "Incorrect file versions")
    print("Restic round trip passed")


if __name__ == "__main__":
    main()

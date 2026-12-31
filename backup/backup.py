#!/usr/bin/env python3
"""Local Docker inventory and reviewed, encrypted restic backups. Linux, Python 3.10+."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import socket
import sqlite3
import subprocess as sp
import sys
import time
from contextlib import closing, contextmanager


def require(ok, message):
    if not ok:
        raise ValueError(message)


def docker(*args):
    # Never resolve a remote Docker context's Source paths against the local disk.
    return ["docker", "--host", "unix://"+os.environ["DM_DOCKER_SOCKET"], *args]


def containers():
    ids = sp.check_output(docker("ps", "-aq", "--no-trunc"), text=True).split()
    require(ids, "No containers found")
    return json.loads(sp.check_output(docker("inspect", "--type", "container", *ids)))


def env(c):
    return dict(v.split("=", 1) for v in c["Config"].get("Env") or [] if "=" in v)


def identity(c):
    labels = c["Config"].get("Labels") or {}
    return (labels.get("com.docker.compose.project") or "@"+c["Name"].lstrip("/"),
            labels.get("com.docker.compose.service") or c["Name"].lstrip("/"))


def image_name(c):
    return c["Config"]["Image"].split("@")[0].split("/")[-1].split(":")[0]


def recommend(c, key, rules):
    project, service, dest, src, kind, volume, rw = key
    image = image_name(c)
    # Deployment image tags can hide the original PostgreSQL image name.
    values = env(c)
    if (dest in ("/var/lib/postgresql", "/var/lib/postgresql/data")
            and values.get("PG_MAJOR", "").isdigit() and values.get("PGDATA")):
        image = "postgres"
    fields = dict(project=project, service=service, dest=dest, source=src,
                  kind=kind, volume=volume, image=image)
    for rule in rules:
        if all((dest == env(c).get(v) if field == "dest_env" else re.fullmatch(v, fields[field]))
               for field, v in rule["match"].items()):
            return {k: v for k, v in rule.items() if k != "match"}
    return {"method": "review"}


def inventory(items):
    rows = {}
    for c in items:
        project, service = identity(c)
        for m in c["Mounts"]:
            if m["Type"] == "tmpfs":
                continue
            key = (project, service, m["Destination"], m.get("Source", ""),
                   m["Type"], m.get("Name", ""), bool(m["RW"]))
            require(key not in rows, f"Ambiguous replicas: {key}")
            rows[key] = c
    return rows


def compose_paths(group):
    prefix = "com.docker.compose.project."
    return sorted({tuple((c["Config"].get("Labels") or {}).get(prefix+k) or ""
                         for k in ("working_dir", "config_files", "environment_file")) for c in group})


def platform_sources(items, profiles):
    """Pin host paths from Compose labels, never interpolation results or secret values."""
    result = {}
    for project in sorted({identity(c)[0] for c in items}):
        group = [c for c in items if identity(c)[0] == project]
        for name, spec in profiles.items():
            if not (re.fullmatch(spec["project"], project) or
                    any(re.fullmatch(spec["image"], image_name(c)) for c in group)):
                continue
            require(project not in result, f"Conflicting profiles: {project}")
            directories, compose, env_files = set(), set(), set()
            labels = compose_paths(group)
            for directory, configs, environments in labels:
                if not directory or not Path(directory).is_absolute():
                    continue
                root = Path(directory)
                directories.add(root)
                for value_list, paths in [(configs, compose), (environments, env_files)]:
                    for value in value_list.split(","):
                        if value:
                            paths.add(root/value)
            files = set()
            for root in directories:
                files.update(root/f for f in spec["files"])
            if not env_files:
                env_files.update(root/".env" for root in directories)
            if not compose:
                compose.update(root/"compose.yaml" for root in directories)
            result[project] = dict(profile=name, labels=[list(row) for row in labels], required=spec["required"],
                                   files=sorted(map(str, files | compose | env_files)))
    return result


def platform_files(cfg, items, selected, rows, rules):
    sources = set()
    for project, profile in cfg.get("platforms", {}).items():
        if project not in selected:
            continue
        labels = compose_paths([c for c in items if identity(c)[0] == project])
        require([list(row) for row in labels] == profile["labels"], f"Compose paths changed: {project}")
        require(profile["files"], f"Missing platform paths for {project}, review Compose labels")
        for path in profile["files"]:
            if path in profile.get("excluded_files", []):
                continue
            source = checked(path)
            require(source.is_file(), f"Expected platform file: {path}")
            sources.add(source)
        for service, mounts in profile["required"].items():
            for dest, method in mounts.items():
                matches = [key for key, c in rows.items() if key[:2] == (project, service)
                           and key[2] == (env(c).get(dest[1:]) if dest.startswith("$") else dest)]
                require(len(matches) == 1 and rules[matches[0]]["method"] == method,
                        f"Missing {method} coverage for {project}/{service} {dest}")
    return sources


def services(items, selected):
    return sorted([(*identity(c), c["Id"], c["Image"]) for c in items if identity(c)[0] in selected])


def template(items, rules, defaults=None):
    rows = inventory(items)
    dirs = {(c["Config"].get("Labels") or {}).get("com.docker.compose.project.working_dir")
            for c in items}
    candidates = sorted(str(Path(d)/".env") for d in dirs if d and Path(d).is_absolute())
    options = json.loads((defaults or Path(__file__).with_name("defaults.json")).read_text())
    platforms = platform_sources(items, options.pop("profiles", {}))
    return dict(**options, platforms=platforms, env_candidates=candidates, approved=False,
                extra=[], sqlite=[], projects=sorted({identity(c)[0] for c in items}),
                mounts=[dict(mount=k, **recommend(rows[k], k, rules)) for k in sorted(rows)])


def checked(path):
    p = Path(path)
    require(p.is_absolute() and p.resolve(strict=True) == p and p != Path("/"),
            f"Need existing canonical absolute path: {p}")
    require(not any(p.is_relative_to(root) for root in ("/dev", "/sys", "/proc", "/run"))
            and (p.is_dir() or p.is_file()), f"Unsafe source: {p}")
    return p


def overlap(a, b):
    return a.is_relative_to(b) or b.is_relative_to(a)


def db_running(container):
    state = container.get("State") or {}
    return bool(state.get("Running") and not state.get("Paused") and not state.get("Restarting"))


def plan(cfg, items, *, for_policy=False):
    """Only policy validation may defer live DB checks. Never read this flag from saved config."""
    selected = set(cfg["projects"])
    require(selected and selected <= {identity(c)[0] for c in items}, "Missing project, run discover")
    rows = inventory([c for c in items if identity(c)[0] in selected])
    rules = {tuple(r["mount"]): r for r in cfg["mounts"] if r["mount"][0] in selected}
    require(len(rules) == sum(r["mount"][0] in selected for r in cfg["mounts"]), "Duplicate mount rules")
    require(set(rows) == set(rules), f"Mount drift, review discover: {set(rows)^set(rules)}")
    require("platforms" in cfg, "Old configuration: run discover and review platform sources")
    files = {checked(s) for s in cfg["extra"]}
    files.update(platform_files(cfg, items, selected, rows, rules))
    sqlite = {checked(s) for s in cfg["sqlite"]}
    dumps, protected, manifest = {}, {}, []
    for key, c in sorted(rows.items()):
        project, service, dest, src, kind, volume, rw = key
        rule = rules[key]
        method = "skip" if rule.get("excluded") else rule["method"]
        manifest.append(dict(mount=key, method=method, image=c["Image"], container=c["Id"]))
        if method == "skip":
            continue
        require(kind in ("bind", "volume"), f"Unsupported mount: {key}")
        p = checked(src)
        if method == "files":
            require(not (dest == "/var/lib/postgresql" and any(p.glob("*/docker/PG_VERSION"))),
                    f"Live database requires export: {p}")
            require(not any((p/marker).exists() for marker in ("PG_VERSION", "WiredTiger", "ibdata1")),
                    f"Live database requires export: {p}")

        def child(path):
            require(not Path(path).is_absolute() and ".." not in Path(path).parts,
                    f"Expected relative child: {path}")
            return p/path

        if method in ("postgres", "mongo"):
            protected.setdefault(p, []).append((rule, c, manifest[-1]))
        elif method in ("files", "subset"):
            if method == "files":
                files.add(p)
            for item in rule.get("include", []):
                files.add(checked(child(item)))
            for item in rule.get("optional", []):
                if child(item).exists():
                    files.add(checked(child(item)))
                else:
                    print("Missing optional metadata:", child(item), file=sys.stderr)
            for item in rule.get("sqlite", []):
                sqlite.add(checked(child(item)))
            for item in rule.get("optional_sqlite", []):
                if child(item).exists():
                    sqlite.add(checked(child(item)))
            for var in rule.get("sqlite_env", []):
                sqlite.add(checked(child(Path(env(c)[var]).relative_to(dest))))
        else:
            raise ValueError(f"Choose explicit method for {key}")
    # A retired bootstrap container can still reference the live database.
    # Only export through an included container, never through an excluded one.
    db_mounts = {(r["mount"][0], r["mount"][1], r["mount"][2], r["mount"][3])
                 for r in cfg["mounts"] if r["method"] in ("postgres", "mongo")}
    for path, group in protected.items():
        rule, c, _ = group[0]
        project, service, dest = rule["mount"][:3]
        conflict = f"Database mount conflict: {project}/{service}"
        peers = {item["Id"]: item for item in items for mount in item["Mounts"]
                 if mount.get("Source") == str(path)
                 and (*identity(item), mount["Destination"], str(path)) in db_mounts}
        require(sum(bool(item.get("State", {}).get("Running")) for item in peers.values()) <= 1, conflict)
        for other, item, _ in group:
            require(other["method"] == rule["method"] and other["mount"][2] == dest
                    and (rule["method"] != "postgres" or env(item).get("PGDATA") == env(c).get("PGDATA")),
                    conflict)
        active = [(r, item) for r, item, _ in group if db_running(item)]
        if not for_policy:
            require(active, f"DB unavailable: {project}/{service}")
        exporter, container = active[0] if active else (rule, c)
        cid = container["Id"]
        dumps[cid] = (exporter, container)
        if len(group) > 1:
            for _, _, entry in group:
                entry["export_container"] = cid
    require(files or sqlite or dumps, "Empty backup")
    for raw in cfg.get("excluded_paths", []):
        path = Path(raw).resolve()
        require(not any(overlap(source, path) for source in files | sqlite),
                "An included path overlaps an excluded source. Review nested or shared paths.")
    require(all(not overlap(p, db) for p in files | sqlite for db in protected), "Raw live DB overlap")
    require(all(p.is_file() for p in sqlite), "SQLite path must be a file")
    files = {p for p in files if not any(parent in files for parent in p.parents)}
    return sorted(files), sorted(sqlite), dumps, manifest


def dump(rule, c, stage):
    method = rule["method"]
    prefix = stage / c["Id"][:12]
    cmd = docker("exec")
    if method == "postgres":
        # Peer auth for Flow, local socket trust for Hub. Includes global roles.
        cmd += ["-u", rule["os_user"], c["Id"], "pg_dumpall", "-w", "-h", rule["socket"],
                "-U", env(c).get(rule["user_env"], rule["default_user"])]
        target = prefix.with_suffix(".sql")
        data = b""
    else:
        values = env(c)
        cmd += ["-i", c["Id"], "mongodump", "--archive", "--authenticationDatabase="+rule["auth_db"],
                "--username", values[rule["user_env"]], "--config=/dev/stdin"]
        target = prefix.with_suffix(".archive")
        data = json.dumps({"password": values[rule["password_env"]]}).encode()
    with target.open("xb") as out:
        sp.run(cmd, input=data, stdout=out, check=True, timeout=7200)
    require(target.stat().st_size > 0, "Empty database export")
    return target.name


def sqlite_copy(src, dest):
    deadline = time.monotonic() + 1800

    def progress(*_):
        require(time.monotonic() < deadline, "SQLite backup timeout")

    with closing(sqlite3.connect(src.as_uri()+"?mode=ro", uri=True)) as db, \
            closing(sqlite3.connect(dest)) as copy:
        db.backup(copy, pages=256, progress=progress)
        require(copy.execute("PRAGMA quick_check").fetchall() == [("ok",)], "Bad SQLite copy")


@contextmanager
def staging(work):
    stage = work/"current"
    stage.mkdir(mode=0o700)  # Refuse stale data from a killed job.
    try:
        yield stage
    finally:
        shutil.rmtree(stage)


def space(p, cfg):
    require(shutil.disk_usage(p).free >= cfg["min_free_gib"] * 1024**3, f"Low free space: {p}")


def destination(cfg, repo, sources):
    if repo.startswith(("sftp:", "s3:https://")):
        require(not cfg["mount"] and not cfg["uuid"], "Remote target has local disk guard")
        return
    path = Path(repo)
    require(path.is_absolute() and path.resolve() == path and path.parent.is_dir(), "Check local repository parent")
    require(not any(overlap(p, path) for p in sources), "Repository overlaps source/work")
    if cfg["mount"]:
        mount = checked(cfg["mount"])
        require(path.is_relative_to(mount) and os.path.ismount(mount), "Missing backup mount")
        require(cfg["uuid"] and sp.check_output(["findmnt", "-n", "-o", "UUID", "-T", str(mount)],
                                               text=True).strip() == cfg["uuid"], "Wrong disk UUID")
    else:
        require(not cfg["uuid"], "Missing mount path")
    space(path if path.exists() else path.parent, cfg)


def retention(policy):
    require(set(policy) == {"last", "within", "daily", "weekly", "monthly"}, "Check retention keys")
    flags = []
    for key, n in policy.items():
        if key == "within":
            require(re.fullmatch(r"[1-9][0-9]*[hdmy]", n), "Invalid keep-within")
        else:
            require(type(n) is int and n >= 0 and (key != "last" or n >= 2), "Keep at least two")
        if n:
            flags += ["--keep-"+key, str(n)]
    return flags


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["discover", "plan", "init", "run", "scheduled", "preview", "check"])
    parser.add_argument("--defaults", type=Path, help="Discovery defaults JSON")
    parser.add_argument("--rules", type=Path, default=Path(__file__).with_name("rules.json"))
    parser.add_argument("--socket", default=os.environ.get("DM_DOCKER_SOCKET", "/var/run/docker.sock"))
    parser.add_argument("-c", "--config", default="/etc/dm-backup/config.json")
    parser.add_argument("-r", "--repo", help="Override repository (same disk guard)")
    parser.add_argument("--prune", action="store_true", help="Reclaim unused data after scheduled forget")
    args = parser.parse_args()
    os.environ["DM_DOCKER_SOCKET"] = args.socket
    if args.action == "discover":
        print(json.dumps(template(containers(), json.loads(args.rules.read_text()), args.defaults), indent=2, ensure_ascii=False))
        return
    cfg = json.loads(Path(args.config).read_text())
    repo = args.repo or cfg["repository"]
    work = Path(cfg["work"])
    require(work.is_absolute() and work == work.resolve() and work != Path("/"), "Invalid work path")
    name = cfg["name"]
    require(re.fullmatch("[a-zA-Z0-9_-]+", name), "Invalid policy name")
    require(not name.endswith("-pending"), "Reserved tag suffix")
    tag = "dm-"+name
    host = socket.gethostname()
    scope = ["--host", host, "--tag", tag]
    keep = retention(cfg["retention"])
    if args.action in ("check", "preview"):
        items = []
        files, sqlite, dumps, manifest = [], [], {}, []
    else:
        items = containers()
        files, sqlite, dumps, manifest = plan(cfg, items)
    for project in sorted({identity(c)[0] for c in items} - set(cfg["projects"])):
        print("Out of scope:", project, file=sys.stderr)
    metadata = dict(services=services(items, cfg["projects"]),
                    platforms={k: v for k, v in cfg.get("platforms", {}).items() if k in cfg["projects"]})
    sources = files + sqlite + [Path(r["mount"][3]) for r in manifest if r["method"] != "skip"]
    require(not any(overlap(p, work) for p in sources), "Work directory overlaps source")
    destination(cfg, repo, sources+[work])
    if args.action == "plan":
        print(json.dumps(dict(**metadata, mounts=manifest, files=files, sqlite=sqlite, tag=tag,
                              keep=keep), default=str, indent=2, ensure_ascii=False))
        return
    require(cfg.get("approved") is True, "Review plan and set approved to true")
    password = checked(os.environ["RESTIC_PASSWORD_FILE"])
    require(password.is_file() and password.stat().st_mode & 0o077 == 0 and
            not any(password.is_relative_to(p) for p in sources+[work]), "Isolate password file (0600)")
    work.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(work.stat().st_uid == os.geteuid() and work.stat().st_mode & 0o077 == 0,
            "Work directory must be private (0700) and owned by runner")
    with (work/"lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)

        def restic(*cmd, **kw):
            return sp.run(["restic", "-r", repo, *cmd], check=True, stdin=sp.DEVNULL, **kw)

        forget = ["forget", *scope, "--group-by", "host,tags", *keep]
        if args.action == "init":
            restic("init")
            return
        if args.action == "check":
            restic("check")
            return
        if args.action == "preview":
            restic(*forget, "--dry-run")
            return
        restic("cat", "config", stdout=sp.DEVNULL)
        space(work, cfg)
        with staging(work) as stage:
            exports = {}
            exclude = []
            for i, src in enumerate(sqlite):
                require(not any(ch in str(src) for ch in "*?[]\\\n"), "Unsafe SQLite exclude pattern")
                target = stage/f"sqlite-{i}.db"
                sqlite_copy(src, target)
                exports[target.name] = str(src)
                for suffix in ("", "-wal", "-shm", "-journal"):
                    exclude += ["--exclude", str(src)+suffix]
            for cid, (rule, c) in dumps.items():
                exports[dump(rule, c, stage)] = cid
            info = dict(**metadata, host=host, mounts=manifest, exports=exports, files=files)
            (stage/"manifest.json").write_text(json.dumps(info, default=str, indent=2))
            original = (files, sqlite, manifest)
            def unchanged():
                current = containers()
                require(services(current, cfg["projects"]) == metadata["services"], "Services changed")
                paths, dbs, _, mounts = plan(cfg, current)
                require((paths, dbs, mounts) == original, "Sources changed during backup")

            unchanged()
            space(work, cfg)
            destination(cfg, repo, sources+[work])
            # Incomplete snapshots must never count towards retention of successful runs.
            previous = json.loads(restic("snapshots", *scope, "--latest", "1", "--json",
                                         stdout=sp.PIPE, text=True).stdout) or []
            parent = ["--parent", max(previous, key=lambda x: x["time"])["id"]] if previous else []
            result = restic("backup", *parent, "--json", "--host", host, "--tag", tag+"-pending",
                            *exclude, "--", str(stage), *map(str, files), stdout=sp.PIPE, text=True)
            summary = json.loads(result.stdout.strip().splitlines()[-1])
            sid = summary["snapshot_id"]
            require(re.fullmatch("[a-f0-9]{8,64}", sid), "Missing snapshot ID")
            unchanged()
            restic("tag", "--set", tag, sid)
            print("Snapshot metrics", json.dumps(dict(id=sid, size=summary.get("total_bytes_processed"),
                                                      added=summary.get("data_added_packed", summary.get("data_added")))))
            print("Committed:", tag, "new bytes:", summary.get("data_added"))
        if args.action == "scheduled":
            restic("check")
            restic(*forget, *(["--prune"] if args.prune else []))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, sp.SubprocessError, sqlite3.Error) as exc:
        sys.exit(f"Backup failed: {exc}")

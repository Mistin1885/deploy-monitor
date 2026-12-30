#!/usr/bin/env python3
"""Generate units without installing or enabling them."""
import argparse
from pathlib import Path
import re
import subprocess

p = argparse.ArgumentParser()
p.add_argument("--when", default="*-*-* 02:15:00")
p.add_argument("--directory", default="/opt/dm-backup")
p.add_argument("--config", default="/etc/dm-backup/config.json")
p.add_argument("--env", default="/etc/dm-backup/runner.env")
p.add_argument("--unit", default="dm-backup")
p.add_argument("--output", type=Path, required=True)
a = p.parse_args()
if not re.fullmatch("[a-zA-Z0-9_-]+", a.unit) or not all(
        re.fullmatch("/[a-zA-Z0-9_./-]+", s) for s in (a.directory, a.config, a.env)):
    p.error("Use absolute paths without spaces and a simple unit name")
if any(ch in a.when for ch in "\r\n%"):
    p.error("Invalid calendar expression")
subprocess.run(["systemd-analyze", "calendar", "--", a.when], check=True)
a.output.mkdir(parents=True, exist_ok=True)
for ext in ("service", "timer"):
    source = Path(__file__).with_name("dm-backup."+ext+".in").read_text()
    for k, v in dict(ENV=a.env, DIR=a.directory, CONFIG=a.config, WHEN=a.when).items():
        source = source.replace("@"+k+"@", v)
    with (a.output/(a.unit+"."+ext)).open("x") as out:
        out.write(source)

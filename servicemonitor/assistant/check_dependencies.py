"""Validate the same direct versions and workflow imports used by the image."""
from importlib.metadata import version
from pathlib import Path
import sys

if sys.version_info < (3, 12):
    raise RuntimeError('Assistant tests require Python 3.12 or newer')
for line in Path(__file__).with_name('requirements.txt').read_text().splitlines():
    if line.strip() and not line.startswith('#'):
        package, expected = line.split('==')
        if version(package) != expected:
            raise RuntimeError(f'{package} must use the version in assistant/requirements.txt')

# Import the actual workflow so missing transitive modules fail before tests.
from workflow import Workflow, PrivateSqliteSaver  # noqa: E402,F401
print('Assistant dependency check passed (LangGraph, LangSmith, SQLite checkpointing).')

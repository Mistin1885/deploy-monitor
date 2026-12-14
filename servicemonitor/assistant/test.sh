#!/usr/bin/env bash
# Prepare an isolated development environment, then run assistant regressions.
set -euo pipefail
assistant_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_dir="$(cd -- "$assistant_dir/../.." && pwd)"
test_env="${ASSISTANT_TEST_ENV:-$repo_dir/.dev/assistant-venv}"
export UV_CACHE_DIR="${UV_CACHE_DIR:-$repo_dir/.dev/uv-cache}"
export LANGSMITH_TRACING=false LANGCHAIN_TRACING_V2=false LANGGRAPH_STRICT_MSGPACK=true
mkdir -p "$repo_dir/.dev"
exec 9>"$repo_dir/.dev/assistant-tests.lock"
flock 9

check_environment() {
  "$test_env/bin/python" "$assistant_dir/check_dependencies.py"
}

prepare_venv() {
  local python="${ASSISTANT_PYTHON:-python3}"
  if command -v uv >/dev/null; then
    if [[ ! -x "$test_env/bin/python" ]]; then
      uv venv --python "$python" "$test_env"
    fi
  elif ! "$test_env/bin/python" -m pip --version >/dev/null 2>&1; then
    # A failed Debian/Ubuntu venv bootstrap can leave a Python executable without pip.
    if ! command -v "$python" >/dev/null; then
      printf 'Assistant test Python was not found: %s\n' "$python" >&2
      return 1
    fi
    if ! "$python" -c 'import venv, ensurepip' 2>/dev/null; then
      printf '%s lacks venv/ensurepip support. Install it before deploying.\n' "$python" >&2
      echo 'On Debian or Ubuntu, run: sudo apt-get install python3-venv' >&2
      echo 'For a custom ASSISTANT_PYTHON, install its matching pythonX.Y-venv package.' >&2
      return 1
    fi
    "$python" -m venv "$test_env"
  fi
}

if [[ "${1:-}" == --prepare-only ]]; then
  check_environment >/dev/null 2>&1 || prepare_venv
  exit 0
fi

if ! check_environment 2>/dev/null; then
  prepare_venv
  if command -v uv >/dev/null; then
    uv pip install --python "$test_env/bin/python" -r "$assistant_dir/requirements.txt"
    uv pip check --python "$test_env/bin/python"
  else
    "$test_env/bin/python" -m pip install -r "$assistant_dir/requirements.txt"
    "$test_env/bin/python" -m pip check
  fi
  check_environment
fi
cd "$repo_dir"
exec "$test_env/bin/python" -m unittest discover -s "$assistant_dir/tests" -p 'test_*.py' "$@"

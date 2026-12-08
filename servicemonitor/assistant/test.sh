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

if ! check_environment 2>/dev/null; then
  if command -v uv >/dev/null; then
    if [[ ! -x "$test_env/bin/python" ]]; then
      uv venv --python "${ASSISTANT_PYTHON:-python3}" "$test_env"
    fi
    uv pip install --python "$test_env/bin/python" -r "$assistant_dir/requirements.txt"
    uv pip check --python "$test_env/bin/python"
  else
    if [[ ! -x "$test_env/bin/python" ]]; then
      "${ASSISTANT_PYTHON:-python3}" -m venv "$test_env"
    fi
    "$test_env/bin/python" -m pip install -r "$assistant_dir/requirements.txt"
    "$test_env/bin/python" -m pip check
  fi
  check_environment
fi
cd "$repo_dir"
exec "$test_env/bin/python" -m unittest discover -s "$assistant_dir/tests" -p 'test_*.py' "$@"

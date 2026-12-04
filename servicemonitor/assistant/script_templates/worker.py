"""Runs only inside the tool container, in a fresh process for each job."""
import importlib
import json
import os
from pathlib import Path
import sys


def main():
    request = json.loads(Path(sys.argv[1]).read_text())
    source = Path(os.environ.get('TOOL_SOURCE', '/app')).resolve()
    sys.path.insert(0, str(source))
    module = importlib.import_module(request['entry'][:-3].replace('/', '.'))
    function = getattr(module, request['function'])
    result = function(**request['values'])
    # Explicitly supported contract; no pickle or arbitrary object serialization.
    encoded = json.dumps(result, ensure_ascii=False, allow_nan=False)
    if len(encoded.encode()) > 1024 * 1024:
        raise ValueError('The returned result exceeds 1 MB. Write a report file instead.')
    Path(sys.argv[2]).write_text(encoded)


if __name__ == '__main__':
    main()

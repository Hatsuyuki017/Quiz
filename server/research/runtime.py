"""Fetch the pinned notebook runtime for the image. Never download at request time."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import urlopen
import hashlib
import json
import sys
import time

CDN = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/'
MANIFEST = json.loads(Path(__file__).with_name('runtime.json').read_text())


def install(target):
    target.mkdir(parents=True, exist_ok=True)

    def fetch(item):
        name, expected = item
        path = target / name
        if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest() == expected:
            return
        for attempt in range(3):
            try:
                with urlopen(CDN + name, timeout=45) as response:
                    data = response.read(32 << 20)
                if hashlib.sha256(data).hexdigest() != expected:
                    raise ValueError('Unexpected digest for ' + name)
                path.write_bytes(data)
                return
            except Exception:
                if attempt == 2:
                    raise
                time.sleep(2 ** attempt)
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(fetch, MANIFEST.items()))


if __name__ == '__main__':
    install(Path(sys.argv[1]))

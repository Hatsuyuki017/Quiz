"""Read-only checks against a deployed public build. No cookies or API tokens."""
import json
import re
import sys
import time
from urllib.request import urlopen

BASE = 'https://hatsuyuki-backend.onrender.com'


def verify(sha, get=urlopen):
    if not re.fullmatch('[a-f0-9]{40}', sha):
        raise ValueError('Invalid revision')
    with get(BASE + '/api/health', timeout=10) as response:
        if json.load(response) != {'ok': True} or response.headers.get('X-Quiz-Revision') != sha:
            return False
    for path, marker in [('/', b'Quiz Ledger'), ('/omni/', b'omni.js'), ('/omni/calendar.html', b'calendar-ready')]:
        with get(BASE + path, timeout=10) as response:
            if response.status != 200 or marker not in response.read():
                return False
    return True


if __name__ == '__main__':
    for attempt in range(45):
        try:
            if verify(sys.argv[1]):
                print('Live Quiz, Omni and calendar verified at', sys.argv[1])
                break
        except (OSError, json.JSONDecodeError):
            pass
        time.sleep(8)
    else:
        raise SystemExit('Expected revision was not healthy within the release window. Inspect Render events.')

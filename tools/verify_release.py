"""Read-only checks against a deployed public build. No cookies or API tokens."""
import json
import re
import sys
import time
from urllib.request import urlopen

BASE = 'https://hatsuyuki-backend.onrender.com'
# Task 23: the main account domain, the read-only public API and the static site
# are checked separately so a release record can say which entry runs what.
ACCOUNT = 'https://account.hatsuyuki.app'
PUBLIC_API = 'https://api.hatsuyuki.app'
PAGES = 'https://study.hatsuyuki.app'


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


def _status(get, url):
    try:
        with get(url, timeout=10) as response:
            return response.status, response.headers, response.read()
    except OSError as error:
        return getattr(error, 'code', 0) or 0, {}, b''


def entries(sha, get=urlopen):
    """Read-only report for every entry. True means the check passed."""
    report = {}
    status, headers, body = _status(get, ACCOUNT + '/api/health')
    report['account.revision'] = status == 200 and headers.get('X-Quiz-Revision') == sha
    report['account.ready'] = _status(get, ACCOUNT + '/api/ready')[0] == 200
    status, _, body = _status(get, PUBLIC_API + '/api/public?limit=1')
    report['public.list'] = status == 200 and body.startswith(b'{')
    # The public host must refuse private routes rather than serve them.
    report['public.private-refused'] = _status(get, PUBLIC_API + '/api/me')[0] in (403, 404)
    status, _, body = _status(get, PAGES + '/')
    report['pages.index'] = status == 200 and b'Quiz Ledger' in body and b'js/offline.js' in body
    report['pages.summary'] = _status(get, PAGES + '/banks/summary.json')[0] == 200
    return report


if __name__ == '__main__':
    if len(sys.argv) > 2 and sys.argv[2] == '--entries':
        result = entries(sys.argv[1])
        print(json.dumps(result, indent=1))
        raise SystemExit(0 if all(result.values()) else 1)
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

"""Read-only checks against the checked-out release. No cookies or API tokens."""
import json
from pathlib import Path
import re
import sys
import time
from urllib.request import HTTPRedirectHandler, build_opener

BASE = 'https://hatsuyuki-backend.onrender.com'
PRIMARY = 'https://account.hatsuyuki.app'
# Task 23: the main account domain, the read-only public API and the static site
# are checked separately so a release record can say which entry runs what.
ACCOUNT = PRIMARY
PUBLIC_API = 'https://api.hatsuyuki.app'
PAGES = 'https://study.hatsuyuki.app'
ROOT = Path(__file__).resolve().parents[1]
ARTWORK = ('js/avatars.js', 'js/folio.js', 'css/folio.css')


class NoRedirect(HTTPRedirectHandler):
    # A redirect to the other host must not disguise a broken account origin.
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


fetch = build_opener(NoRedirect()).open


def verify_host(base, sha, get=fetch):
    with get(base + '/api/health', timeout=10) as response:
        if (response.status != 200 or response.headers.get('X-Quiz-Revision') != sha
                or json.load(response) != {'ok': True}):
            return False
    for path, marker in [('/', b'Quiz Ledger'), ('/omni/', b'omni.js')]:
        with get(base + path, timeout=10) as response:
            page = response.read()
            if response.status != 200 or marker not in page or b'src="js/config.js"' not in page:
                return False
        with get(base + path + 'js/config.js', timeout=10) as response:
            match = re.fullmatch(rb'window\.QL_CONFIG = (\{.*\});\s*', response.read())
            if response.status != 200 or not match:
                return False
            config = json.loads(match[1])
            if config.get('accountHost') is not True or config.get('accountOrigin') != base:
                return False
        for name in ARTWORK:
            if ('"' + name + '"').encode() not in page:
                return False
            with get(base + path + name, timeout=10) as response:
                if response.status != 200 or response.read() != (ROOT / name).read_bytes():
                    return False
    with get(base + '/omni/calendar.html', timeout=10) as response:
        return response.status == 200 and b'calendar-ready' in response.read()


def verify(sha, get=fetch):
    if not re.fullmatch('[a-f0-9]{40}', sha):
        raise ValueError('Invalid revision')
    for base in (BASE, PRIMARY):
        if not verify_host(base, sha, get):
            return False
    return True


def _status(get, url):
    try:
        with get(url, timeout=10) as response:
            return response.status, response.headers, response.read()
    except OSError as error:
        return getattr(error, 'code', 0) or 0, {}, b''


def entries(sha, get=fetch):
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
    report['pages.index'] = status == 200 and b'Quiz Ledger' in body and b'landing/home.js' in body and b'practice.html' in body
    status, _, body = _status(get, PAGES + '/practice.html')
    report['pages.practice'] = status == 200 and b'Quiz Ledger' in body and b'js/offline.js' in body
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
                print('Live Quiz, Omni, avatar collection and calendar verified on', PRIMARY, 'and', BASE, 'at', sys.argv[1])
                break
        except (OSError, json.JSONDecodeError) as exc:
            print('Release check pending:', exc, flush=True)
        time.sleep(8)
    else:
        raise SystemExit('Expected revision was not healthy on both account hosts. Inspect Render events and custom domain status.')

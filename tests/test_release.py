from io import BytesIO
from pathlib import Path
import os
import subprocess
import sys
import tempfile
import unittest
from tools import pages, verify_release

SHA = 'a'*40


class ReleaseTests(unittest.TestCase):
    def test_only_current_healthy_release_is_accepted(self):
        hosts = ('https://hatsuyuki-backend.onrender.com', 'https://account.hatsuyuki.app')
        bodies = {}
        for host in hosts:
            bodies[host + '/api/health'] = b'{"ok":true}'
            bodies[host + '/omni/calendar.html'] = b'calendar-ready'
            for path, marker in [('/', 'Quiz Ledger'), ('/omni/', 'omni.js')]:
                prefix = host + path
                bodies[prefix] = (marker + '<script src="js/config.js"></script>'
                                  '<script src="js/avatars.js"></script><script src="js/folio.js"></script>'
                                  '<link href="css/folio.css">').encode()
                bodies[prefix + 'js/config.js'] = (
                    'window.QL_CONFIG = {"accountOrigin":"' + host + '","accountHost":true};').encode()
                for file in verify_release.ARTWORK:
                    bodies[prefix + file] = (verify_release.ROOT / file).read_bytes()

        def response(url, timeout):
            result = BytesIO(bodies[url])
            result.headers = {'X-Quiz-Revision': SHA}
            result.status = 200
            return result

        self.assertFalse(verify_release.verify('b'*40, response))
        self.assertTrue(verify_release.verify(SHA, response))
        with self.assertRaises(ValueError):
            verify_release.verify('invalid', response)
        for host, other in zip(hosts, reversed(hosts)):
            for path, broken in [
                ('/api/health', b'{"ok":false}'),
                ('/omni/calendar.html', b'unavailable'),
                ('/omni/', b'omni.js'),
                ('/js/config.js', b'window.QL_CONFIG = {"accountHost":false};'),
                ('/omni/js/config.js', bodies[other + '/js/config.js']),
                ('/js/avatars.js', b'legacy avatars'),
                ('/omni/js/folio.js', b'unavailable'),
                ('/css/folio.css', b''),
            ]:
                with self.subTest(host=host, path=path):
                    original = bodies[host + path]
                    bodies[host + path] = broken
                    self.assertFalse(verify_release.verify(SHA, response))
                    bodies[host + path] = original

    def test_legacy_release_has_no_pages_publisher(self):
        workflow = (verify_release.ROOT / '.github/workflows/pages.yml').read_text()
        self.assertNotRegex(workflow, r'actions/(?:upload-pages-artifact|deploy-pages|configure-pages)@')
        self.assertNotRegex(workflow, r'(?:pages|id-token):\s*write|github-pages|--site\b')
        self.assertNotIn('refs/heads/gh-pages', workflow)

    def test_each_entry_is_reported_separately(self):
        pages_html = b'<title>Quiz Ledger</title><script src="landing/home.js?v=1"></script><a href="practice.html">'
        practice_html = b'<title>Quiz Ledger</title><script src="js/offline.js?v=1"></script>'
        table = {verify_release.ACCOUNT + '/api/health': (200, {'X-Quiz-Revision': SHA}, b'{"ok":true}'),
                 verify_release.ACCOUNT + '/api/ready': (200, {}, b'{}'),
                 verify_release.PUBLIC_API + '/api/public?limit=1': (200, {}, b'{"items":[]}'),
                 verify_release.PUBLIC_API + '/api/me': (404, {}, b''),
                 verify_release.PAGES + '/': (200, {}, pages_html),
                 verify_release.PAGES + '/practice.html': (200, {}, practice_html),
                 verify_release.PAGES + '/banks/summary.json': (200, {}, b'{}')}
        def get(url, timeout):
            status, headers, body = table[url]
            if status >= 400:
                from urllib.error import HTTPError
                raise HTTPError(url, status, 'refused', {}, None)
            result = BytesIO(body)
            result.status, result.headers = status, headers
            return result
        self.assertTrue(all(verify_release.entries(SHA, get).values()))
        report = verify_release.entries('b'*40, get)
        self.assertFalse(report['account.revision'])
        self.assertTrue(report['pages.index'])
        self.assertTrue(report['pages.practice'])
        table[verify_release.PAGES + '/'] = (200, {}, practice_html)
        self.assertFalse(verify_release.entries(SHA, get)['pages.index'])
        table[verify_release.PAGES + '/practice.html'] = (404, {}, b'')
        self.assertFalse(verify_release.entries(SHA, get)['pages.practice'])
        table[verify_release.PUBLIC_API + '/api/me'] = (200, {}, b'{"user":null}')
        self.assertFalse(verify_release.entries(SHA, get)['public.private-refused'])

    def test_release_has_no_server_or_local_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            site = Path(tmp)
            pages.stage(site)
            names = {f.relative_to(site).as_posix() for f in site.rglob('*') if f.is_file()}
            self.assertTrue({'index.html','banks/catalog.json','CNAME','js/app.js','templates/all-types.zh.json'} <= names)
            artwork = {'gnr', 'aladdin-sane', 'unknown-pleasures', 'cyberpunk-edgerunners', 'kanagawa',
                       'attack-on-titan', 'ghost-of-tsushima', 'slam-dunk'}
            self.assertEqual({f'css/icons/{name}.png' for name in artwork},
                             {name for name in names if name.startswith('css/icons/')})
            self.assertEqual((site/'CNAME').read_text().strip(),'study.hatsuyuki.app')
            for name in names:
                self.assertNotRegex(name, r'^(server|docs|tests|tools|runtime|\.git)/|\.(?:sqlite|env|key|pem|db)')
            with self.assertRaises(SystemExit):
                pages.stage(site)

    def test_ci_rejects_persistent_or_production_environment(self):
        for k in ('RENDER', 'RENDER_DATA_SECRET', 'DATA_DIR','RENDER_DEPLOY_HOOK'):
            process = subprocess.run([sys.executable, 'tools/ci.py'], capture_output=True, text=True,
                                     env={**os.environ,k:'fake-value'},timeout=8)
            self.assertNotEqual(process.returncode,0)
            self.assertIn('Do not use deployment credentials',process.stderr)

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
        def response(url, timeout):
            suffix = url.removeprefix(verify_release.BASE)
            result = BytesIO({'/api/health': b'{"ok":true}', '/': b'Quiz Ledger',
                              '/omni/': b'omni.js', '/omni/calendar.html': b'calendar-ready'}[suffix])
            result.headers = {'X-Quiz-Revision': SHA}
            result.status = 200
            return result
        self.assertFalse(verify_release.verify('b'*40, response))
        self.assertTrue(verify_release.verify(SHA, response))
        with self.assertRaises(ValueError):
            verify_release.verify('invalid', response)

    def test_release_has_no_server_or_local_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            site = Path(tmp)
            pages.stage(site)
            names = {f.relative_to(site).as_posix() for f in site.rglob('*') if f.is_file()}
            self.assertTrue({'index.html','banks/catalog.json','CNAME','js/app.js'} <= names)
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

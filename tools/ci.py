"""Build and check Quiz with local fixtures. No production access is required."""
import argparse
import gzip
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

import bundle
import pages

ROOT = Path(__file__).resolve().parents[1]
OMNI_ASSETS = ('omni.js', 'omni.css', 'service.mjs', 'calendar.html.gz')
REVISION = ROOT / 'server/omni/source.txt'


def run(*cmd, cwd=ROOT):
    subprocess.run(cmd, cwd=cwd, check=True)


def integrate(source):
    sha = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=source, text=True).strip()
    if not re.fullmatch('[a-f0-9]{40}', sha):
        raise ValueError('Expected the full Omni revision')
    if subprocess.check_output(['git', 'status', '--porcelain'], cwd=source):
        raise ValueError('Use a clean Omni checkout for the release build')
    # Research assets sit outside the four-file workspace sync. A changed
    # Python worker or browser module requires a matching account-host commit.
    research = source/'cloud/research/prepare.py'
    if research.exists():
        run(sys.executable, '-B', str(research), '--check', str(ROOT/'server/research'))
    run(sys.executable, 'tools/summary.py', '--check')
    run(sys.executable, 'tools/coverage.py')
    run(sys.executable, 'tools/check_workflows.py')
    run(sys.executable, '-B', '-m', 'unittest', 'discover', '-s', 'tests', '-p', 'test_*.py', cwd=source)
    with tempfile.TemporaryDirectory() as tmp:
        stage = Path(tmp)
        run(sys.executable, 'cloud/build.py', str(stage), cwd=source)
        if {f.name for f in stage.iterdir()} != set(OMNI_ASSETS):
            raise ValueError('Unexpected Omni build output')
        for name in OMNI_ASSETS:
            new, old = stage/name, REVISION.parent/name
            if new.is_symlink() or not new.is_file():
                raise ValueError(name)
            # Preserve identical calendars across OS and zlib versions.
            if name.endswith('.gz') and old.exists() and gzip.decompress(new.read_bytes()) == gzip.decompress(old.read_bytes()):
                continue
            shutil.copyfile(new, old)
        tests = source/'cloud/omni.test.mjs'
        if tests.is_symlink() or not tests.is_file():
            raise ValueError('Missing cloud integration tests')
        shutil.copyfile(tests, ROOT/'tests/omni.test.mjs')
        REVISION.write_text(sha+'\n', encoding='ascii')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--omni', type=Path, help='Rebuild from this clean checkout before testing')
    parser.add_argument('--site', type=Path, help='Stage Pages in an empty directory')
    parser.add_argument('--allow-skips', action='store_true',
                        help='Local quick run: let the browser and baseline-rollback checks skip when Playwright or Git history is missing')
    args = parser.parse_args()
    # By default a missing browser or a shallow clone fails the build instead of passing silently (acceptance 24, 32).
    if not args.allow_skips:
        os.environ['QL_REQUIRE_BROWSER'] = '1'
        os.environ['QL_REQUIRE_BASELINE'] = '1'
    if any(os.environ.get(k) for k in ('RENDER_DATA_SECRET','RENDER_DEPLOY_HOOK','DATA_KEY','DATA_DIR',
             'OWNER_ACTIVATION_CODE','RENDER','RESEND_API_KEY','SENDGRID_API_KEY')):
        raise SystemExit('Do not use deployment credentials or a persistent database for tests')
    if args.omni:
        integrate(args.omni.resolve())
    run('node', 'tools/schema.mjs', '--check')
    run(sys.executable, 'tools/build.py', '--check')
    if bundle.render(bundle.BANKS) != (bundle.BANKS/'bundle.js').read_text(encoding='utf-8'):
        raise SystemExit('Regenerate banks/bundle.js with python3 tools/bundle.py')
    run(sys.executable, '-B', '-m', 'unittest', 'discover', '-s', 'tests', '-p', 'test_*.py')
    run('node', '--test', *sorted(str(p) for p in (ROOT/'tests').glob('*.test.mjs')))
    run('node', 'tests/ui.mjs')
    run('node', 'tests/rankings-ui.mjs')
    run('node', 'tests/recheck-ui.mjs')
    run('node', 'tests/acceptance3-ui.mjs')
    run('node', 'tests/acceptance4-ui.mjs')
    run('node', 'tests/acceptance5-ui.mjs')
    run('node', 'tests/acceptance6-ui.mjs')
    run('node', 'tests/browser/rankings.e2e.mjs')
    run('node', 'tools/preview.mjs')
    run('node', 'tests/preview.mjs')
    if args.site:
        pages.stage(args.site.resolve())


if __name__ == '__main__':
    main()

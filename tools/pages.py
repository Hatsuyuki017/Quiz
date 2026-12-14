"""Stage the static, publicly distributable part of Quiz Ledger only."""
import argparse
import hashlib
import json
import re
from pathlib import Path
from shutil import copyfile

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ('index.html', 'js/*.js', 'css/*.css', 'css/icons/gnr.png', 'css/icons/aladdin-sane.png',
          'css/icons/unknown-pleasures.png', 'css/icons/cyberpunk-edgerunners.png', 'css/icons/kanagawa.png',
          'css/icons/attack-on-titan.png', 'css/icons/ghost-of-tsushima.png', 'css/icons/slam-dunk.png',
          'vendor/katex/katex.min.js', 'vendor/katex/katex.min.css',
          'vendor/typography/*.woff2', 'vendor/typography/LICENSE-*.txt',
          'vendor/katex/fonts/*.woff*', 'vendor/katex/fonts/*.ttf',
          'vendor/katex/LICENSE', 'banks/bundle.js', 'banks/catalog.json', 'banks/summary.json',
          'templates/bank.template.json', 'templates/quickstart.zh.json', 'templates/all-types.zh.json', 'LICENSE')


def stage(target):
    if target.exists() and any(target.iterdir()):
        raise SystemExit('Output directory must be empty')
    catalog = json.loads((ROOT / 'banks/catalog.json').read_text(encoding='utf-8'))
    patterns = list(PUBLIC)
    for term in catalog['semesters']:
        for course in term['courses']:
            bank = course['bank']
            if not re.fullmatch(r'(?:[\w-]+/)*[\w.-]+\.json', bank):
                raise SystemExit('Invalid bank path')
            patterns.extend(['banks/' + bank, 'banks/' + bank[:-5] + '.figures.json'])
    for pattern in patterns:
        for path in ROOT.glob(pattern):
            if path.is_symlink() or not path.is_file() or ROOT not in path.resolve().parents:
                raise SystemExit('Unexpected asset: ' + str(path))
            dest = target / path.relative_to(ROOT)
            dest.parent.mkdir(exist_ok=True, parents=True)
            copyfile(path, dest)
    # A new HTML response should not reuse cached scripts or styles from
    # an earlier Pages release. Keep local and account builds untouched.
    def versioned(match):
        name = match.group(2)
        version = hashlib.sha256((target / name).read_bytes()).hexdigest()[:12]
        return match.group(1) + name + '?v=' + version + '"'

    index = target / 'index.html'
    html = re.sub(r'(<script src="|<link rel="stylesheet" href=")([\w./-]+\.(?:js|css))"',
                  versioned, index.read_text(encoding='utf-8'))
    index.write_text(html, encoding='utf-8')
    (target / '.nojekyll').touch()
    (target / 'CNAME').write_text('study.hatsuyuki.app\n', encoding='utf-8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('target', type=Path, nargs='?', default=ROOT / '_site')
    stage(parser.parse_args().target)

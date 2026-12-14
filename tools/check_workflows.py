"""Report GitHub Actions that are not pinned to a full commit SHA (task 23).

    python3 tools/check_workflows.py           # report only
    python3 tools/check_workflows.py --strict  # fail on unpinned actions
Pinning needs SHAs reviewed by a maintainer; this tool never guesses them.
"""
import re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
found = []
for path in sorted((ROOT / '.github/workflows').glob('*.y*ml')):
    for n, line in enumerate(path.read_text(encoding='utf-8').splitlines(), 1):
        m = re.search(r'uses:\s*([\w.-]+/[\w./-]+)@([\w.-]+)', line)
        if m and not re.fullmatch(r'[0-9a-f]{40}', m.group(2)):
            found.append(f'{path.relative_to(ROOT)}:{n} {m.group(1)}@{m.group(2)}')
print(f'{len(found)} action reference(s) not pinned to a commit SHA')
for item in found:
    print('  ' + item)
if found and '--strict' in sys.argv:
    raise SystemExit(1)

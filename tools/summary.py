"""Write banks/summary.json: a light catalog of built-in banks (task 17).

Online pages read this small file first and fetch a bank only when it is
selected, resumed or searched. Counts here must match the bank files; CI runs
`python3 tools/summary.py --check`.
"""
import hashlib, json, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TYPES = ('true_false', 'single_choice', 'multiple_choice', 'fill_blank')


def render():
    catalog = json.loads((ROOT / 'banks/catalog.json').read_text(encoding='utf-8'))
    out = {}
    for course in (c for s in catalog['semesters'] for c in s['courses']):
        raw = (ROOT / 'banks' / course['bank']).read_bytes()
        qs = json.loads(raw)['questions']
        out[course['id']] = {'count': len(qs), 'types': {t: n for t in TYPES if (n := sum(q.get('type') == t for q in qs))},
                             'figures': sum(1 for q in qs if q.get('figure')), 'hash': hashlib.sha256(raw).hexdigest()[:12]}
    return json.dumps({'schema': 'quiz-ledger/summary@1', 'courses': out}, ensure_ascii=False, indent=1) + '\n'


if __name__ == '__main__':
    path = ROOT / 'banks/summary.json'
    if '--check' in sys.argv:
        if not path.exists() or path.read_text(encoding='utf-8') != render():
            raise SystemExit('Regenerate banks/summary.json with python3 tools/summary.py')
    else:
        path.write_text(render(), encoding='utf-8')

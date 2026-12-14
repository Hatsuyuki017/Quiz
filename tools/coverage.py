"""Metadata coverage of the built-in banks (task 20).

Prints, per course, how many questions carry a topic, tags, a difficulty and an
explanation, and compares with banks/coverage.json so CI shows the change.
    python3 tools/coverage.py            # report and diff
    python3 tools/coverage.py --write    # accept the current numbers as the new reference
No metadata is generated here: explanations and topics come only from reviewed sources.
"""
import json, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FIELDS = ('topic', 'tags', 'difficulty', 'explanation')


def present(q, key):
    v = q.get(key)
    if isinstance(v, str):
        return bool(v.strip())
    if isinstance(v, list):
        return bool(v)
    return v is not None


def measure():
    catalog = json.loads((ROOT / 'banks/catalog.json').read_text(encoding='utf-8'))
    out = {}
    for course in (c for s in catalog['semesters'] for c in s['courses']):
        qs = json.loads((ROOT / 'banks' / course['bank']).read_text(encoding='utf-8'))['questions']
        out[course['id']] = {'questions': len(qs), **{k: sum(present(q, k) for q in qs) for k in FIELDS},
                             'none': sum(not any(present(q, k) for k in FIELDS) for q in qs)}
    return out


def main():
    now = measure()
    ref_path = ROOT / 'banks/coverage.json'
    if '--write' in sys.argv:
        ref_path.write_text(json.dumps(now, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    ref = json.loads(ref_path.read_text(encoding='utf-8')) if ref_path.exists() else {}
    print('course'.ljust(18) + ''.join(k.rjust(13) for k in ('questions',) + FIELDS + ('none',)))
    for cid, row in now.items():
        cells = []
        for k in ('questions',) + FIELDS + ('none',):
            delta = row[k] - ref.get(cid, {}).get(k, row[k])
            pct = '' if k == 'questions' else f" {row[k] * 100 // max(row['questions'], 1)}%"
            cells.append((f"{row[k]}{pct}" + (f" ({delta:+d})" if delta else '')).rjust(13))
        print(cid.ljust(18) + ''.join(cells))
    total = {k: sum(r[k] for r in now.values()) for k in ('questions',) + FIELDS + ('none',)}
    print('total'.ljust(18) + ''.join(str(total[k]).rjust(13) for k in total))


if __name__ == '__main__':
    main()

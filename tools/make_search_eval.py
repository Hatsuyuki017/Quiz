"""Build tests/search/queries.json from the built-in banks (task 20).

Every query is cut from real question text or ids, so no label is invented;
"accept" lists every question whose text contains the cut (or the id itself).
The set still needs a human pass: see "review" in the file. Run:
    python3 tools/make_search_eval.py
"""
import json, random, re, unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
rng = random.Random(20261214)
catalog = json.loads((ROOT / 'banks/catalog.json').read_text())
courses = [c for s in catalog['semesters'] for c in s['courses']]
banks = {c['id']: json.loads((ROOT / 'banks' / c['bank']).read_text()) for c in courses}

def norm(s):
    return re.sub(r'\s+', ' ', unicodedata.normalize('NFKC', s).lower()).strip()

def containing(text):
    t = norm(text)
    return sorted(f"{cid}:{q['id']}" for cid, b in banks.items() for q in b['questions'] if t in norm(q['question']))

cases = []
for c in courses:
    qs = banks[c['id']]['questions']
    code = banks[c['id']]['course']['code']
    for q in rng.sample(qs, 8):
        cases.append({'q': f"{code} {q['id']}", 'kind': 'id', 'accept': [f"{c['id']}:{q['id']}"]})
    picked = 0
    for q in rng.sample(qs, len(qs)):
        if picked >= 10:
            break
        text = re.sub(r'\$[^$]*\$|_{4,}|[（）()“”"]', ' ', q['question'])
        words = re.findall(r'[一-鿿]{6,}|[A-Za-z][A-Za-z ]{12,}[A-Za-z]', text)
        if not words:
            continue
        w = max(words, key=len)
        cut = w[2:10] if re.match(r'[一-鿿]', w) else ' '.join(w.split()[:3])
        accept = containing(cut)
        if not accept or len(accept) > 5:
            continue
        cases.append({'q': cut, 'kind': 'stem', 'accept': accept})
        picked += 1
        if picked % 3 == 0 and len(cut) >= 6 and re.match(r'[一-鿿]', cut):
            typo = cut[:3] + '某' + cut[4:]
            cases.append({'q': typo, 'kind': 'typo', 'accept': accept})
    for q in rng.sample(qs, len(qs)):
        m = re.search(r'\$([^$]{3,30})\$', q['question'])
        if m:
            accept = containing('$' + m.group(1) + '$')
            if 0 < len(accept) <= 5:
                cases.append({'q': '$' + m.group(1) + '$', 'kind': 'formula', 'accept': accept})
                if sum(1 for x in cases if x['kind'] == 'formula' and x['accept'][0].startswith(c['id'] + ':')) >= 2:
                    break
cases.append({'q': 'transition matrix', 'kind': 'phrase', 'accept': containing('transition matrix')})
cases.append({'q': '转移矩阵', 'kind': 'alias', 'accept': containing('transition matrix')})
cases.append({'q': 'TF01', 'kind': 'id', 'accept': ['statx303-2026s2:TF01', 'ao-2026s2:TF01']})
out = {'about': 'Cut from built-in question text by tools/make_search_eval.py; accept = every question containing the cut. Not yet reviewed by a person.',
       'review': 'pending', 'cases': cases}
path = ROOT / 'tests/search/queries.json'
path.parent.mkdir(exist_ok=True)
path.write_text(json.dumps(out, ensure_ascii=False, indent=1) + '\n')
print(len(cases), 'queries →', path.relative_to(ROOT))

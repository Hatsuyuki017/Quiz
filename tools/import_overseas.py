"""Build the offline name index from Hipo's world_universities_and_domains.json."""
import argparse
import json
import re
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

# Retain separate historical choices for institutions that have merged.
additions = {'AU': ['Adelaide University'], 'JP': ['Institute of Science Tokyo'],
             'FR': ['Sorbonne University']}
renamed = {
    ('AU', 'Flinders University of South Australia'): 'Flinders University',
    ('AU', 'James Cook University of North Queensland'): 'James Cook University',
    ('AU', 'University of Western Sydney'): 'Western Sydney University',
    ('AU', 'Royal Melbourne Institute of Technology'): 'RMIT University',
    ('GB', "King's College London, University of London"): "King's College London",
    ('GB', 'London School of Economics and Political Science, University of London'): 'London School of Economics and Political Science',
    ('GB', 'University College London, University of London'): 'University College London',
    ('CH', 'ETHZ - ETH Zurich'): 'ETH Zurich',
    ('CH', 'EPFL - EPF Lausanne'): 'École polytechnique fédérale de Lausanne',
}
exclude = {'Linuwel School', 'University of California, Office of the President',
           'Johns Hopkins University Applied Physics Laboratory', 'CHUV - University Hospital Lausanne'}
def build(rows):
    by_country = defaultdict(dict)
    for row in rows:
        cc = row['alpha_two_code'].upper()
        if cc in {'CN', 'MO', 'TW', 'HK'} or not re.fullmatch('[A-Z]{2}', cc):
            continue
        name = unicodedata.normalize('NFC', ' '.join(row['name'].split()))
        name = name.replace('\x93', '“').replace('\x94', '”')
        if not name or name in exclude or re.search(r'\b(?:High School|Secondary School|Primary School|School District)\b', name, re.I):
            continue
        if re.search(r'[<>\x00-\x1f\x7f-\x9f]', name):
            raise ValueError(name)
        name = renamed.get((cc,name), name)
        by_country[cc].setdefault(name.casefold(),name)
    for cc, names in additions.items():
        for name in names:
            by_country[cc][name.casefold()]=name
    counts=Counter(k for group in by_country.values() for k in group)
    return {cc:[name if counts[k]==1 else f'{name} ({cc})' for k,name in sorted(group.items())]
            for cc,group in sorted(by_country.items()) if group}

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path)
    parser.add_argument('--out',type=Path,default=Path(__file__).resolve().parents[1]/'server/data/overseas-schools.json')
    args=parser.parse_args()
    countries=build(json.loads(args.source.read_text(encoding='utf8')))
    args.out.write_text('{\n'+',\n'.join('  "'+cc+'":'+json.dumps(v,ensure_ascii=False,separators=(',',':')) for cc,v in countries.items())+'\n}\n',encoding='utf8')
    print(sum(map(len,countries.values())), 'names in',len(countries),'countries and territories')

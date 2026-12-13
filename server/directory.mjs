import { readFileSync } from 'node:fs';

const data = name => JSON.parse(readFileSync(new URL('./data/' + name + '.json', import.meta.url)));
const extra = data('additions');
const overseas = data('overseas-options');
const regions = data('overseas-schools');
const regionByName = new Map(Object.entries(regions).flatMap(([code,names])=>names.map(name=>[name,code])));
const schools = [...new Set([...data('schools'), ...Object.keys(extra.schools), ...regionByName.keys()])];
// Keep region codes aligned with schools; approved additions are appended, never re-indexed.
const schoolRegions = schools.map(s=>regionByName.get(s) || '');
const departments = data('departments');
const schoolMajors = {};
for (const [school, entry] of Object.entries(overseas.schools)) {
  if (!regionByName.has(school)) throw Error('Unrecognised overseas school: '+school);
  departments[school] = [...new Set(entry.departments)];
  if (entry.majors) schoolMajors[school] = [...new Set(entry.majors)];
}
for (const [school, list] of Object.entries(extra.schools)) {
  departments[school] = [...new Set([...(departments[school] || []), ...list])];
}
const common = [...new Set([...data('common'), ...overseas.departments])];
const majors = [...new Set([...data('undergraduate'), ...data('vocational-graduate'), ...extra.majors, ...overseas.majors])];
const international = {
  departments:overseas.departments, majors:overseas.majors,
  source:'https://github.com/Hipo/university-domains-list',
  license:readFileSync(new URL('./data/LICENSE-hipo',import.meta.url),'utf8')
};
// Enrollment cohorts use the calendar year in China, even on overseas hosts.
const year = () => new Date(Date.now()+8*3600000).getUTCFullYear();
export const directory = {
  schools, schoolRegions, departments, common, majors, schoolMajors, international, aliases:overseas.aliases,
  get grades() {
    const last=Math.min(year(),2099);
    return Array.from({length:last-1999},(_,i)=>(last-i)+'级');
  }
};

export function validStudy({school, department, major, grade},{schools,departments,grades}=directory) {
  return schools.includes(school) && majors.includes(major) && grades.includes(grade)
    && (common.includes(department) || !!departments[school]?.includes(department));
}

export function studyDirectory(sql) {
  let current,serialized,compiledYear;
  function refresh() {
    const bySchool={...departments}, names=new Set(schools);
    for (const {school,department} of sql('SELECT * FROM approved_schools').all()) {
      names.add(school);
      if (department) bySchool[school]=[...new Set([...(bySchool[school] || []),department])];
    }
    const list=[...names];
    current={...directory,schools:list,schoolRegions:list.map(s=>regionByName.get(s)||''),departments:bySchool};
    compiledYear=year();
    serialized=JSON.stringify(current);
  }
  refresh();
  function latest() {
    if (compiledYear!==year()) refresh();
    return current;
  }
  return {refresh, get:()=>{latest();return serialized;}, valid:body=>validStudy(body,latest()),has:name=>current.schools.includes(name)};
}

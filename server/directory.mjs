import { readFileSync } from 'node:fs';

const data = name => JSON.parse(readFileSync(new URL('./data/' + name + '.json', import.meta.url)));
const extra = data('additions');
const schools = [...new Set([...data('schools'), ...Object.keys(extra.schools)])];
const departments = data('departments');
for (const [school, list] of Object.entries(extra.schools)) {
  departments[school] = [...new Set([...(departments[school] || []), ...list])];
}
const common = data('common');
const majors = [...new Set([...data('undergraduate'), ...data('vocational-graduate'), ...extra.majors])];
// Enrollment cohorts use the calendar year in China, even on overseas hosts.
const year = () => new Date(Date.now()+8*3600000).getUTCFullYear();
export const directory = {
  schools, departments, common, majors,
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
    current={...directory,schools:[...names],departments:bySchool};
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

// Round 2, P1-08 (Quiz PR #7 review): the host's route limits and the research worker's limits
// come from one place. The worker reports them at start (research_limits.py --limits) and an
// invalid configuration stops the start, instead of the host and the worker each clamping it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { researchLimits } from '../server/research/service.mjs';
import { routes } from '../server/policy.mjs';

const MIB = 1024 * 1024;
const clean = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('OMNI_RESEARCH_')));

test('route body limits for research match what the worker accepts', () => {
  const limits = researchLimits(clean());
  const route = method => routes.find(r => r.name === 'research.' + method);
  // A backup volume is posted to /api/research/import; JSON and upload chunks go by PUT/POST below it.
  assert.equal(route('post').body, limits.archive);
  assert.equal(route('put').body, limits.body);
  assert.ok(limits.volume < limits.archive, 'a backup volume fits one request');
  assert.ok(limits.file <= limits.volume, 'one file always fits one backup volume');
});

test('a 64 MiB account is a valid configuration; invalid values stop the start with the reason', () => {
  const limits = researchLimits({ ...clean(), OMNI_RESEARCH_ACCOUNT_MIB: '64' });
  assert.equal(limits.account, 64 * MIB);
  assert.equal(limits.archive, 52 * MIB);
  assert.throws(() => researchLimits({ ...clean(), OMNI_RESEARCH_ACCOUNT_MIB: '64MB' }), /OMNI_RESEARCH_ACCOUNT_MIB='64MB' is not a positive whole number/);
  assert.throws(() => researchLimits({ ...clean(), OMNI_RESEARCH_FILE_MIB: '4096' }), /OMNI_RESEARCH_FILE_MIB=4096 is outside 1\.\.48/);
  assert.throws(() => researchLimits({ ...clean(), OMNI_RESEARCH_FILE_MIB: '40', OMNI_RESEARCH_ACCOUNT_MIB: '32' }), /larger than OMNI_RESEARCH_ACCOUNT_MIB/);
});

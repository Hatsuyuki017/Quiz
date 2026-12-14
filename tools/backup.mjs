#!/usr/bin/env node
// Encrypted, consistent backups and isolated restores for the Quiz/Omni database (item 02).
//
//   node tools/backup.mjs backup  --data DIR --out DIR [--keep-days 30]
//   node tools/backup.mjs restore --in FILE --to EMPTY_DIR --journal FILE (--expect-seq N [--expect-uid M] | --live-db FILE)
//   node tools/backup.mjs verify  --data DIR [--live-db FILE | --expect-seq N [--expect-uid M]]
//
// BACKUP_KEY (43 base64url characters, 32 bytes) encrypts backups. It must differ from
// DATA_KEY and be stored separately: whoever holds both can read everything.
// verify also needs DATA_KEY to decrypt one sample profile.
//
// A backup uses SQLite's online backup API, so the service can keep running.
// A restore never touches the source: it writes a fresh directory, checks integrity
// and foreign keys, runs migrations, signs every session out, deletes pending email
// codes, replays opt-outs and deletions recorded after the backup point, and keeps the
// rankings closed until `verify` has passed.
//
// The privacy journal is numbered (see journal() in server/rankings.mjs) and every backup
// records the last number it already contains. A restore only counts the replay as
// complete when the journal exists, has no gaps after that number, and reaches the latest
// number taken from a source independent of the journal itself: --live-db reads the
// original database's metadata privacy_seq read-only, --expect-seq takes the number from
// monitoring (/api/owner/metrics reports privacySeq). The journal's own last line proves
// nothing about lines lost after it, so without such an anchor the replay is "unanchored".
// Any incomplete replay still finishes the copy but raises an alert and keeps the rankings
// closed. Every restored copy holds all logins except the owner's until `verify` passes,
// because a deletion it could not replay would otherwise let a deleted account sign in.
// The copy is built in a temporary file and only renamed to ledger.sqlite when the whole
// restore committed, so a failed restore never leaves a database that `verify` could open.
// Events for accounts created after the backup point are skipped: those accounts do not
// exist in the snapshot, so there is nothing of theirs to hide or delete.
import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, readdirSync as list } from 'node:fs';
import { join, resolve } from 'node:path';
import { migrate, inspect } from '../server/migrations.mjs';
import { vault } from '../server/secrets.mjs';

const MAGIC = 'quiz-ledger-backup/v1';

function key(name = 'BACKUP_KEY', env = process.env) {
  const value = env[name];
  if (!/^[A-Za-z0-9_-]{43}$/.test(value || '')) throw Error(name + ' must be 43 base64url characters');
  if (name === 'BACKUP_KEY' && env.DATA_KEY && env.DATA_KEY === value) throw Error('BACKUP_KEY must differ from DATA_KEY');
  return Buffer.from(value, 'base64url');
}

export async function createBackup({data, out, env = process.env, now = Date.now(), keepDays = 30}) {
  const source = join(resolve(data), 'ledger.sqlite');
  if (!existsSync(source)) throw Error('No database at ' + source);
  const secret = key('BACKUP_KEY', env);
  mkdirSync(out, {recursive: true, mode: 0o700});
  const started = Date.now();
  const temp = join(out, '.snapshot-' + randomBytes(6).toString('hex') + '.sqlite');
  const db = new DatabaseSync(source);
  try {
    await sqliteBackup(db, temp);
    const plain = readFileSync(temp);
    const check = new DatabaseSync(temp, {readOnly: true});
    const facts = inspect(check);
    const version = check.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v || 0;
    const privacySeq = Number(check.prepare("SELECT value FROM metadata WHERE key='privacy_seq'").get()?.value || 0);
    check.close();
    if (facts.integrity !== 'ok') throw Error('Snapshot failed the integrity check');
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', secret, iv);
    const header = {format: MAGIC, created: now, schema: version, privacySeq, sha256: createHash('sha256').update(plain).digest('hex'), bytes: plain.length};
    cipher.setAAD(Buffer.from(JSON.stringify(header)));
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    const name = 'ledger-' + new Date(now).toISOString().replace(/[:.]/g, '-') + '.qlbak';
    const file = join(out, name);
    writeFileSync(file, Buffer.concat([Buffer.from(JSON.stringify(header) + '\n'), iv, cipher.getAuthTag(), body]), {mode: 0o600});
    db.prepare("INSERT INTO metadata VALUES('last_backup',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(now));
    // Retention: drop backups older than keepDays, never the one just written.
    const cutoff = now - keepDays * 86400000;
    for (const f of list(out)) if (f.endsWith('.qlbak') && f !== name && statSync(join(out, f)).mtimeMs < cutoff) rmSync(join(out, f));
    return {file, ...header, counts: facts.counts, ms: Date.now() - started};
  } finally {
    db.close();
    rmSync(temp, {force: true});
  }
}

export function readBackup(file, env = process.env) {
  const raw = readFileSync(file);
  const split = raw.indexOf(0x0a);
  const header = JSON.parse(raw.subarray(0, split).toString());
  if (header.format !== MAGIC) throw Error('Not a Quiz Ledger backup');
  const rest = raw.subarray(split + 1);
  const decipher = createDecipheriv('aes-256-gcm', key('BACKUP_KEY', env), rest.subarray(0, 12));
  decipher.setAAD(Buffer.from(JSON.stringify(header)));
  decipher.setAuthTag(rest.subarray(12, 28));
  const plain = Buffer.concat([decipher.update(rest.subarray(28)), decipher.final()]);
  if (createHash('sha256').update(plain).digest('hex') !== header.sha256) throw Error('Backup checksum mismatch');
  return {header, plain};
}

const ACTIONS = new Set(['rankings-on', 'rankings-off', 'account-deleted']);
// The fields a replay needs, checked before anything is applied. null when the line is usable.
function entryProblem(entry) {
  if (!entry || typeof entry !== 'object') return 'not an object';
  if (!Number.isSafeInteger(entry.uid) || entry.uid < 1 || entry.uid > 999999999) return 'missing or invalid user';
  if (!ACTIONS.has(entry.action)) return 'missing or unknown action';
  if (entry.action !== 'account-deleted' && !(Number.isSafeInteger(entry.version) && entry.version >= 1)) return 'missing or invalid participation version';
  if (!Number.isFinite(entry.at)) return 'missing time';
  return null;
}

// Reads the journal and decides whether it provably covers everything after the backup.
export function readJournal(journal, base, expect = null, created = Infinity) {
  const result = {status: 'complete', path: journal || null, base, last: base, entries: [], maxUid: 0, problem: null};
  const fail = (status, problem) => Object.assign(result, {status, problem, entries: []});
  if (!Number.isSafeInteger(base)) return fail('unverifiable', 'This backup predates numbered privacy journals; take a new backup before relying on it');
  if (!journal || !existsSync(journal)) return fail('missing', 'Privacy journal not found: ' + (journal || '(not given)'));
  let previous = null;
  const lines = readFileSync(journal, 'utf8').split('\n');
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { return fail(i === lines.length - 1 ? 'truncated' : 'corrupt', 'Unreadable journal line ' + (i + 1)); }
    if (entry && typeof entry === 'object' && Number.isSafeInteger(entry.uid) && entry.uid >= 1 && entry.uid <= 999999999 && entry.uid > result.maxUid) {
      result.maxUid = entry.uid;
    }
    if (entry.seq === undefined) {
      // Lines written before numbering. They may only come before the first numbered line.
      if (previous !== null) return fail('corrupt', 'Unnumbered journal line ' + (i + 1) + ' after numbered lines');
      if (entry.at > created) { const bad = entryProblem(entry); if (bad) return fail('corrupt', 'Journal line ' + (i + 1) + ': ' + bad); result.entries.push(entry); }
      continue;
    }
    if (!Number.isSafeInteger(entry.seq) || entry.seq < 1) return fail('corrupt', 'Bad sequence on journal line ' + (i + 1));
    // Every line must say who and what (fourth acceptance round): a line that lost its user or
    // action cannot be replayed, and skipping it would put an opted-out or deleted user back.
    if (entry.seq > base) { const bad = entryProblem(entry); if (bad) return fail('corrupt', 'Journal line ' + (i + 1) + ' (sequence ' + entry.seq + '): ' + bad); }
    // A repeated number can only come from a write whose transaction then failed; replaying it is the cautious choice.
    if (previous !== null && entry.seq !== previous && entry.seq !== previous + 1) return fail('truncated', 'Journal skips from ' + previous + ' to ' + entry.seq);
    if (previous === null && entry.seq > base + 1) return fail('truncated', 'Journal starts at ' + entry.seq + ', after the backup point ' + base);
    previous = entry.seq;
    if (entry.seq > base) result.entries.push(entry);
  }
  result.last = previous ?? 0;
  if (result.last < base) return fail('behind', 'Journal ends at ' + result.last + ' but the backup already contains ' + base);
  if (expect != null && result.last < expect) return fail('behind', 'Journal ends at ' + result.last + ', expected at least ' + expect);
  return result;
}

export function latestSequence(liveDb) {
  // Read-only: the original database is evidence, never a restore target.
  const db = new DatabaseSync(liveDb, {readOnly: true});
  try { return Number(db.prepare("SELECT value FROM metadata WHERE key='privacy_seq'").get()?.value || 0); }
  finally { db.close(); }
}

export function latestIssuedUid(liveDb) {
  const db = new DatabaseSync(liveDb, {readOnly: true});
  try {
    const seq = Number(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='users'").get()?.seq || 0);
    const top = Number(db.prepare('SELECT coalesce(max(uid),0) AS m FROM users').get()?.m || 0);
    const reservedRaw = db.prepare("SELECT value FROM metadata WHERE key='reserved_uid'").get()?.value;
    const reserved = reservedRaw !== undefined && reservedRaw !== '' && Number.isSafeInteger(Number(reservedRaw)) ? Number(reservedRaw) : 0;
    return Math.max(seq, top, reserved);
  } catch (e) {
    throw Error('Unable to determine highest issued account ID from original database (' + e.message + '); restore again with a readable --live-db or --expect-uid');
  } finally { db.close(); }
}

// The latest sequence from a source independent of the journal: the original database
// (read-only) or a number the operator took from monitoring. null means "not given", which is
// different from a verified 0 (a database that never wrote a privacy event).
function independentSequence({liveDb = null, expectSeq = null}) {
  if (liveDb) return {seq: latestSequence(liveDb), source: resolve(liveDb)};
  if (expectSeq === null || expectSeq === undefined || expectSeq === '') return {seq: null, source: null};
  const seq = Number(expectSeq);
  if (!Number.isSafeInteger(seq) || seq < 0) throw Error('--expect-seq must be a whole number');
  return {seq, source: 'expect-seq'};
}

function parseExpectUid(expectUid) {
  if (expectUid === null || expectUid === undefined || expectUid === '') return 0;
  const uid = Number(expectUid);
  if (!Number.isSafeInteger(uid) || uid < 0 || uid > 999999999) throw Error('--expect-uid must be a valid account number');
  return uid;
}

export function restoreBackup({input, to, journal = null, expectSeq = null, expectUid = null, liveDb = null, env = process.env}) {
  const started = Date.now();
  const target = resolve(to);
  if (existsSync(target) && readdirSync(target).length) throw Error('Restore into an empty directory');
  const {header, plain} = readBackup(input, env);
  const {seq: anchor, source} = independentSequence({liveDb, expectSeq});
  const liveUid = liveDb ? latestIssuedUid(liveDb) : 0;
  const explicitUid = parseExpectUid(expectUid);
  mkdirSync(target, {recursive: true, mode: 0o700});
  const file = join(target, 'ledger.sqlite');
  const temp = join(target, '.restore-' + randomBytes(6).toString('hex') + '.sqlite');
  writeFileSync(temp, plain, {mode: 0o600});
  const db = new DatabaseSync(temp);
  let done = false;
  try {
    db.exec('PRAGMA foreign_keys=ON');
    const before = inspect(db);
    if (before.integrity !== 'ok' || before.foreignKeyViolations) throw Error('Restored database is inconsistent');
    const {applied} = migrate(db);
    db.exec('BEGIN IMMEDIATE');
    const replayed = {off: 0, on: 0, deleted: 0, absent: 0};
    let replay;
    let effectiveTarget = anchor;
    try {
      // Nothing issued before the restore may be used afterwards.
      db.exec('DELETE FROM sessions; DELETE FROM challenges;');
      const getMeta = k => db.prepare('SELECT value FROM metadata WHERE key=?').get(k)?.value ?? null;
      const parseNum = raw => (raw !== null && raw !== '' && Number.isSafeInteger(Number(raw)) ? Number(raw) : null);
      // Carry forward monotonic high-water marks when restoring a backup taken from a held/unverified copy:
      // 1. privacy_target can never be downgraded by an older --expect-seq after a higher target was observed.
      // 2. snapshot_issued_uid remembers the original snapshot's real account range separately from post-restore
      //    UID reservations in sqlite_sequence, so post-snapshot users in a complete journal are not misflagged corrupt.
      // 3. reserved_uid preserves previously known max issued UIDs across secondary backups.
      const prevTarget = parseNum(getMeta('privacy_target'));
      const prevSnapshotIssued = parseNum(getMeta('snapshot_issued_uid'));
      const prevReservedUid = parseNum(getMeta('reserved_uid')) || 0;
      const prevLoginHold = getMeta('login_hold') === '1';
      effectiveTarget = anchor === null ? prevTarget : (prevTarget !== null ? Math.max(anchor, prevTarget) : anchor);
      // Nothing happened after the backup point: the copy is already current, with or without a journal file.
      const quiet = anchor !== null && effectiveTarget === header.privacySeq && (!journal || !existsSync(journal));
      replay = quiet ? {status: 'complete', path: journal, base: header.privacySeq, last: anchor, entries: [], problem: null}
        : readJournal(journal, header.privacySeq, effectiveTarget, header.created);
      if (replay.status === 'complete' && anchor === null) {
        Object.assign(replay, {status: 'unanchored', entries: [],
          problem: 'No latest sequence from an independent source (--live-db or --expect-seq); a stale journal copy would look complete'});
      }
      const exists = db.prepare('SELECT 1 FROM users WHERE uid=?');
      // Account numbers only grow (AUTOINCREMENT): an account created after the backup point has a
      // number above the highest one the original snapshot actually issued. A missing account at or
      // below it was deleted before the backup, so a later line for it means the copy is damaged.
      const seqRow = db.prepare("SELECT seq FROM sqlite_sequence WHERE name='users'").get();
      const dbSeq = Number(seqRow?.seq || 0);
      const maxUserUid = Number(db.prepare('SELECT coalesce(max(uid),0) AS m FROM users').get()?.m || 0);
      const snapshotIssued = (prevSnapshotIssued !== null && prevLoginHold)
        ? Math.max(prevSnapshotIssued, maxUserUid)
        : Math.max(dbSeq, maxUserUid);
      const unknown = replay.entries.find(entry => !exists.get(entry.uid) && entry.uid <= snapshotIssued);
      if (unknown) Object.assign(replay, {status: 'corrupt', entries: [],
        problem: 'Journal sequence ' + (unknown.seq ?? '?') + ' names account ' + unknown.uid + ', which the backup does not contain although it was issued before it'});
      for (const entry of replay.entries) {
        if (!exists.get(entry.uid)) {
          if (entry.action === 'account-deleted') {
            const padded = String(entry.uid).padStart(9, '0');
            db.prepare('INSERT OR REPLACE INTO metadata(key,value) VALUES(?,?)').run('research-retire:' + padded, padded);
          }
          replayed.absent++;
          continue;   // created after the backup point
        }
        if (entry.action === 'account-deleted') {
          const padded = String(entry.uid).padStart(9, '0');
          db.prepare('DELETE FROM banks WHERE uid=?').run(entry.uid);
          db.prepare('INSERT OR REPLACE INTO metadata(key,value) VALUES(?,?)').run('research-retire:' + padded, padded);
          db.prepare('DELETE FROM users WHERE uid=? AND uid<>1').run(entry.uid);
          replayed.deleted++;
        } else if (entry.action === 'rankings-off' || entry.action === 'rankings-on') {
          const on = entry.action === 'rankings-on' ? 1 : 0;
          db.prepare(`INSERT INTO ranking_prefs VALUES(?,?,?,?,?) ON CONFLICT(uid) DO UPDATE SET enabled=excluded.enabled,
            version=max(version,excluded.version), updated=excluded.updated`).run(entry.uid, on, entry.version || 1, entry.at, entry.at);
          replayed[on ? 'on' : 'off']++;
        }
      }
      // Never reuse account numbers that the original database or privacy journal already issued
      // (fifth/sixth acceptance rounds; protects research libraries and audit/journal identity).
      const highestUid = Math.max(snapshotIssued, dbSeq, prevReservedUid, replay.maxUid || 0, liveUid, explicitUid);
      if (highestUid > dbSeq) {
        if (seqRow) db.prepare("UPDATE sqlite_sequence SET seq=? WHERE name='users'").run(highestUid);
        else db.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES('users',?)").run(highestUid);
      }
      // Keep the boards closed and ordinary logins held until `verify` has checked the copy.
      db.prepare("INSERT INTO metadata VALUES('rankings_open','0') ON CONFLICT(key) DO UPDATE SET value='0'").run();
      db.prepare("INSERT INTO metadata VALUES('ranking_generation','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1").run();
      const put = db.prepare("INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
      put.run('restored_from', String(header.created));
      put.run('privacy_replay', replay.status);
      // privacy_seq is what this copy really contains: the backup point plus what was replayed.
      // The independent latest number is kept apart, so a backup of an unfinished restore never
      // claims events it skipped, and verify can compare again before it opens anything.
      const applied = replay.status === 'complete' ? replay.last : (header.privacySeq || 0);
      put.run('privacy_seq', String(applied));
      put.run('privacy_target', effectiveTarget === null ? '' : String(effectiveTarget));
      put.run('privacy_source', source || '');
      put.run('snapshot_issued_uid', String(snapshotIssued));
      put.run('reserved_uid', String(highestUid));
      put.run('verify_needs_evidence', '0');
      put.run('login_hold', '1');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    const after = inspect(db);
    db.close();
    renameSync(temp, file);
    done = true;
    const alert = replay.status === 'complete' ? null :
      'ALERT: privacy journal ' + replay.status + ' (' + replay.problem + '). Rankings stay closed and only the owner can sign in; restore again with the complete journal and an independent latest sequence.';
    return {file, backupCreated: header.created, schemaBefore: header.schema, migrationsApplied: applied, replayed,
      replay: {status: replay.status, from: replay.base ?? null, to: replay.status === 'complete' ? replay.last : (header.privacySeq || 0), expected: effectiveTarget, problem: replay.problem}, alert,
      counts: after.counts, integrity: after.integrity, foreignKeyViolations: after.foreignKeyViolations, ms: Date.now() - started};
  } finally {
    if (db.isOpen) db.close();
    // A failed restore leaves nothing behind that could be opened or verified.
    if (!done) { for (const f of [temp, temp + '-wal', temp + '-shm', temp + '-journal']) rmSync(f, {force: true}); }
  }
}

export function verifyRestore({data, env = process.env, open = true, liveDb = null, expectSeq = null, expectUid = null}) {
  const file = join(resolve(data), 'ledger.sqlite');
  if (!existsSync(file)) throw Error('No restored database at ' + file);
  const db = new DatabaseSync(file);
  let restored = false;
  const meta = k => db.prepare('SELECT value FROM metadata WHERE key=?').get(k)?.value ?? null;
  const put = (k, v) => db.prepare('INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v);
  const parseNum = raw => (raw !== null && raw !== '' && Number.isSafeInteger(Number(raw)) ? Number(raw) : null);
  const lock = () => {
    if (!restored) return;
    put('rankings_open', '0');
    put('login_hold', '1');
  };
  const advanceUid = minUid => {
    if (!Number.isSafeInteger(minUid) || minUid <= 0) return;
    const seqRow = db.prepare("SELECT seq FROM sqlite_sequence WHERE name='users'").get();
    const curSeq = Number(seqRow?.seq || 0);
    const maxUser = Number(db.prepare('SELECT coalesce(max(uid),0) AS m FROM users').get()?.m || 0);
    const prevReserved = parseNum(meta('reserved_uid')) || 0;
    if (meta('snapshot_issued_uid') === null && meta('login_hold') === '1') {
      put('snapshot_issued_uid', String(Math.max(curSeq, maxUser)));
    }
    const next = Math.max(curSeq, maxUser, prevReserved, minUid);
    if (next > curSeq) {
      if (seqRow) db.prepare("UPDATE sqlite_sequence SET seq=? WHERE name='users'").run(next);
      else db.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES('users',?)").run(next);
    }
    if (next > prevReserved) put('reserved_uid', String(next));
  };
  try {
    restored = !!db.prepare("SELECT 1 FROM metadata WHERE key='restored_from'").get();
    // Hold ordinary sign-in and rankings up front while verifying a candidate copy: any error,
    // unreadable original database, wrong DATA_KEY or unexpected throw keeps the copy safely closed.
    if (restored && open) lock();
    // Persist independent sequence and issued-UID high-water marks BEFORE checking DATA_KEY or
    // decrypting profiles, so a wrong/malformed key or later failure never forgets a higher target
    // or UID floor (sixth acceptance round, restore-chain).
    const storedSource = meta('privacy_source');
    const storedTarget = parseNum(meta('privacy_target'));
    const needsEvidence = meta('verify_needs_evidence') === '1';
    let latest = storedTarget;
    let evidenceOk = false;
    if (restored) {
      let fresh;
      let observedUid = 0;
      try {
        observedUid = parseExpectUid(expectUid);
        fresh = independentSequence({liveDb, expectSeq});
        if (liveDb) observedUid = Math.max(observedUid, latestIssuedUid(liveDb));
      } catch (e) {
        put('verify_needs_evidence', '1');
        lock();
        throw e;
      }
      if (fresh.seq !== null) {
        latest = storedTarget !== null ? Math.max(storedTarget, fresh.seq) : fresh.seq;
        if (storedTarget === null || latest > storedTarget) put('privacy_target', String(latest));
        if (liveDb) put('privacy_source', resolve(liveDb));
        evidenceOk = true;
      } else if (storedSource && storedSource !== 'expect-seq') {
        if (!existsSync(storedSource)) {
          put('verify_needs_evidence', '1');
        } else {
          try {
            const obsSeq = latestSequence(storedSource);
            observedUid = Math.max(observedUid, latestIssuedUid(storedSource));
            latest = storedTarget !== null ? Math.max(storedTarget, obsSeq) : obsSeq;
            if (storedTarget === null || latest > storedTarget) put('privacy_target', String(latest));
            evidenceOk = true;
          } catch (e) {
            put('verify_needs_evidence', '1');
            lock();
            throw e;
          }
        }
      } else if (storedTarget !== null && !needsEvidence) {
        latest = storedTarget;
        evidenceOk = true;
      }
      if (observedUid > 0) advanceUid(observedUid);
    }
    const facts = inspect(db);
    const box = vault(env.DATA_KEY);
    if (meta('key') !== box.fingerprint) {
      lock();
      return {ok: false, keyMatches: false, integrity: facts.integrity, foreignKeyViolations: facts.foreignKeyViolations, counts: facts.counts};
    }
    const sample = db.prepare('SELECT login,profile FROM users WHERE login IS NOT NULL ORDER BY uid LIMIT 1').get();
    let decrypted = true;
    if (sample) {
      try { decrypted = typeof box.open('user:' + sample.login, sample.profile).username === 'string'; }
      catch { decrypted = false; }
    }
    const totals = db.prepare(`SELECT count(*) AS n FROM ranking_totals t FULL OUTER JOIN
      (SELECT uid,bank_id,count(*) AS attempts,sum(correct) AS correct FROM ranking_facts GROUP BY uid,bank_id) f
      ON f.uid=t.uid AND f.bank_id=t.bank_id WHERE t.attempts IS NOT f.attempts OR t.correct IS NOT f.correct`).get().n;
    const orphans = db.prepare('SELECT count(*) AS n FROM ranking_facts WHERE uid NOT IN (SELECT uid FROM users)').get().n;
    // A restored copy must show a complete privacy replay; a database that was never restored has no marker.
    const replay = meta('privacy_replay');
    let replayOk = replay === null ? !restored : replay === 'complete';
    const applied = Number(meta('privacy_seq') || 0);
    if (restored && replayOk) {
      if (!evidenceOk) replayOk = false;
      if (latest !== null && latest > applied) replayOk = false;
    }
    const ok = facts.integrity === 'ok' && !facts.foreignKeyViolations && decrypted && totals === 0 && orphans === 0 && replayOk;
    if (ok && open) {
      put('rankings_open', '1');
      put('login_hold', '0');
      put('verify_needs_evidence', '0');
      db.prepare("DELETE FROM metadata WHERE key='snapshot_issued_uid'").run();
    } else if (!ok) {
      // A copy that passed once and fails now (the original wrote opt-outs or deletions after
      // the first check) closes again: rankings off and ordinary sign-in held (fourth round).
      lock();
    }
    return {ok, keyMatches: true, privacyReplay: replay, privacySeq: applied, latestSeq: latest, integrity: facts.integrity, foreignKeyViolations: facts.foreignKeyViolations, decrypted, rankingDifferences: totals, orphans, counts: facts.counts};
  } catch (e) {
    try { lock(); } catch {}
    throw e;
  } finally { db.close(); }
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const [command, ...rest] = process.argv.slice(2);
  const args = {};
  for (let i = 0; i < rest.length; i += 2) args[rest[i].replace(/^--/, '')] = rest[i + 1];
  const run = {
    backup: () => createBackup({data: args.data, out: args.out, keepDays: Number(args['keep-days'] || 30)}),
    restore: () => restoreBackup({input: args.in, to: args.to, journal: args.journal || null, expectSeq: args['expect-seq'] ?? null, expectUid: args['expect-uid'] ?? null, liveDb: args['live-db'] || null}),
    verify: () => verifyRestore({data: args.data, expectSeq: args['expect-seq'] ?? null, expectUid: args['expect-uid'] ?? null, liveDb: args['live-db'] || null})
  }[command];
  if (!run) { console.error('Usage: node tools/backup.mjs backup|restore|verify …'); process.exit(2); }
  try {
    const result = await run();
    console.log(JSON.stringify(result, null, 2));
    if (result.alert) { console.error(result.alert); process.exit(3); }
    if (result.ok === false) process.exit(1);
  } catch (e) { console.error(e.message); process.exit(1); }
}

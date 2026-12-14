#!/usr/bin/env node
// Encrypted, consistent backups and isolated restores for the Quiz/Omni database (item 02).
//
//   node tools/backup.mjs backup  --data DIR --out DIR [--keep-days 30]
//   node tools/backup.mjs restore --in FILE --to EMPTY_DIR [--journal FILE]
//   node tools/backup.mjs verify  --data DIR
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
import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, readdirSync as list } from 'node:fs';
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
    check.close();
    if (facts.integrity !== 'ok') throw Error('Snapshot failed the integrity check');
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', secret, iv);
    const header = {format: MAGIC, created: now, schema: version, sha256: createHash('sha256').update(plain).digest('hex'), bytes: plain.length};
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

export function restoreBackup({input, to, journal = null, env = process.env}) {
  const started = Date.now();
  const target = resolve(to);
  if (existsSync(target) && readdirSync(target).length) throw Error('Restore into an empty directory');
  mkdirSync(target, {recursive: true, mode: 0o700});
  const {header, plain} = readBackup(input, env);
  const file = join(target, 'ledger.sqlite');
  writeFileSync(file, plain, {mode: 0o600});
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA foreign_keys=ON');
    const before = inspect(db);
    if (before.integrity !== 'ok' || before.foreignKeyViolations) throw Error('Restored database is inconsistent');
    const {applied} = migrate(db);
    db.exec('BEGIN IMMEDIATE');
    const replayed = {off: 0, on: 0, deleted: 0};
    try {
      // Nothing issued before the restore may be used afterwards.
      db.exec('DELETE FROM sessions; DELETE FROM challenges;');
      if (journal && existsSync(journal)) {
        for (const line of readFileSync(journal, 'utf8').split('\n')) {
          if (!line.trim()) continue;
          const entry = JSON.parse(line);
          if (!(entry.at > header.created) || !Number.isSafeInteger(entry.uid)) continue;
          if (entry.action === 'account-deleted') {
            db.prepare('DELETE FROM banks WHERE uid=?').run(entry.uid);
            db.prepare('DELETE FROM users WHERE uid=? AND uid<>1').run(entry.uid);
            replayed.deleted++;
          } else if (entry.action === 'rankings-off' || entry.action === 'rankings-on') {
            const on = entry.action === 'rankings-on' ? 1 : 0;
            db.prepare(`INSERT INTO ranking_prefs VALUES(?,?,?,?,?) ON CONFLICT(uid) DO UPDATE SET enabled=excluded.enabled,
              version=max(version,excluded.version), updated=excluded.updated`).run(entry.uid, on, entry.version || 1, entry.at, entry.at);
            replayed[on ? 'on' : 'off']++;
          }
        }
      }
      // Keep the boards closed until `verify` has checked the restored data.
      db.prepare("INSERT INTO metadata VALUES('rankings_open','0') ON CONFLICT(key) DO UPDATE SET value='0'").run();
      db.prepare("INSERT INTO metadata VALUES('ranking_generation','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1").run();
      db.prepare("INSERT INTO metadata VALUES('restored_from',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(header.created));
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    const after = inspect(db);
    return {file, backupCreated: header.created, schemaBefore: header.schema, migrationsApplied: applied, replayed,
      counts: after.counts, integrity: after.integrity, foreignKeyViolations: after.foreignKeyViolations, ms: Date.now() - started};
  } finally { db.close(); }
}

export function verifyRestore({data, env = process.env, open = true}) {
  const file = join(resolve(data), 'ledger.sqlite');
  const db = new DatabaseSync(file);
  try {
    const facts = inspect(db);
    const box = vault(env.DATA_KEY);
    if (db.prepare("SELECT value FROM metadata WHERE key='key'").get()?.value !== box.fingerprint) {
      return {ok: false, keyMatches: false, integrity: facts.integrity, foreignKeyViolations: facts.foreignKeyViolations, counts: facts.counts};
    }
    const sample = db.prepare('SELECT login,profile FROM users WHERE login IS NOT NULL ORDER BY uid LIMIT 1').get();
    const decrypted = sample ? typeof box.open('user:' + sample.login, sample.profile).username === 'string' : true;
    const totals = db.prepare(`SELECT count(*) AS n FROM ranking_totals t FULL OUTER JOIN
      (SELECT uid,bank_id,count(*) AS attempts,sum(correct) AS correct FROM ranking_facts GROUP BY uid,bank_id) f
      ON f.uid=t.uid AND f.bank_id=t.bank_id WHERE t.attempts IS NOT f.attempts OR t.correct IS NOT f.correct`).get().n;
    const orphans = db.prepare('SELECT count(*) AS n FROM ranking_facts WHERE uid NOT IN (SELECT uid FROM users)').get().n;
    const ok = facts.integrity === 'ok' && !facts.foreignKeyViolations && decrypted && totals === 0 && orphans === 0;
    if (ok && open) db.prepare("INSERT INTO metadata VALUES('rankings_open','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
    return {ok, keyMatches: true, integrity: facts.integrity, foreignKeyViolations: facts.foreignKeyViolations, decrypted, rankingDifferences: totals, orphans, counts: facts.counts};
  } finally { db.close(); }
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const [command, ...rest] = process.argv.slice(2);
  const args = {};
  for (let i = 0; i < rest.length; i += 2) args[rest[i].replace(/^--/, '')] = rest[i + 1];
  const run = {
    backup: () => createBackup({data: args.data, out: args.out, keepDays: Number(args['keep-days'] || 30)}),
    restore: () => restoreBackup({input: args.in, to: args.to, journal: args.journal || null}),
    verify: () => verifyRestore({data: args.data})
  }[command];
  if (!run) { console.error('Usage: node tools/backup.mjs backup|restore|verify …'); process.exit(2); }
  try {
    const result = await run();
    console.log(JSON.stringify(result, null, 2));
    if (result.ok === false) process.exit(1);
  } catch (e) { console.error(e.message); process.exit(1); }
}

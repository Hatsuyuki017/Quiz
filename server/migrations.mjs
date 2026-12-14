// Versioned, transactional schema migrations for the shared Quiz/Omni database.
//
// Version 1 is the historical schema.sql. It is idempotent, so an installation
// created before this ledger existed is recognised and recorded as version 1.
// Every later step runs once, inside BEGIN IMMEDIATE, and is recorded together
// with a checksum of its SQL. A failure rolls the whole step back, so an
// interrupted upgrade restarts cleanly. Steps only add tables, columns and
// indexes: code from before a step keeps working against the newer schema,
// which is what makes a code rollback safe (see docs/DEPLOYMENT.md).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const baseline = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

export const migrations = [
  {version: 1, name: 'baseline schema.sql', sql: baseline},
  {version: 2, name: 'rankings: preferences, rounds, scored facts and totals', sql: `
    CREATE TABLE IF NOT EXISTS ranking_prefs (
      uid INTEGER PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
      enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
      version INTEGER NOT NULL,
      noticed INTEGER,
      updated INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS ranking_rounds (
      id TEXT PRIMARY KEY,
      uid INTEGER NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
      nonce TEXT NOT NULL,
      pref_version INTEGER NOT NULL,
      created INTEGER NOT NULL,
      expires INTEGER NOT NULL,
      finished INTEGER,
      UNIQUE(uid, nonce)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ranking_rounds_expiry ON ranking_rounds(expires);
    CREATE TABLE IF NOT EXISTS ranking_round_items (
      round_id TEXT NOT NULL REFERENCES ranking_rounds(id) ON DELETE CASCADE,
      bank_id TEXT NOT NULL,
      question_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      fingerprint TEXT NOT NULL,
      eligible INTEGER NOT NULL CHECK (eligible IN (0,1)),
      reason TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(round_id, bank_id, question_id)
    ) STRICT;
    -- One row per accepted, server-graded attempt. The business key prevents
    -- double counting even when a client retries with a new request ID.
    CREATE TABLE IF NOT EXISTS ranking_facts (
      uid INTEGER NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
      round_id TEXT NOT NULL,
      bank_id TEXT NOT NULL,
      question_id TEXT NOT NULL,
      correct INTEGER NOT NULL CHECK (correct IN (0,1)),
      response TEXT NOT NULL,      -- keyed digest of the normalised response, never the answer itself
      rules TEXT NOT NULL,
      version INTEGER NOT NULL,
      created INTEGER NOT NULL,
      PRIMARY KEY(uid, round_id, bank_id, question_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ranking_facts_bank ON ranking_facts(bank_id, uid);
    CREATE TABLE IF NOT EXISTS ranking_totals (
      uid INTEGER NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
      bank_id TEXT NOT NULL,
      attempts INTEGER NOT NULL CHECK (attempts >= 0),
      correct INTEGER NOT NULL CHECK (correct >= 0 AND correct <= attempts),
      PRIMARY KEY(bank_id, uid)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ranking_totals_user ON ranking_totals(uid);
    -- Public takedowns are separate from withdrawing a pending submission.
    CREATE TABLE IF NOT EXISTS takedowns (
      public_id TEXT PRIMARY KEY REFERENCES published(id) ON DELETE CASCADE,
      reason TEXT NOT NULL,
      created INTEGER NOT NULL
    ) STRICT;
    INSERT OR IGNORE INTO metadata VALUES('ranking_generation','0');
  `},
  {version: 3, name: 'sessions: public handle, creation, last use and device label', sql: `
    -- A side table, not new columns: code from before this step still inserts
    -- three-column session rows, so a rollback keeps sign-in working.
    CREATE TABLE IF NOT EXISTS session_meta (
      digest TEXT PRIMARY KEY REFERENCES sessions(digest) ON DELETE CASCADE,
      handle TEXT UNIQUE NOT NULL,
      created INTEGER NOT NULL,
      seen INTEGER NOT NULL,
      label TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(uid, expires);
  `},
  {version: 4, name: 'audit trail and time-limited access grants', sql: `
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor INTEGER,
      action TEXT NOT NULL,
      target TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      created INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS audit_by_time ON audit_log(created);
    CREATE TABLE IF NOT EXISTS access_grants (
      bank TEXT PRIMARY KEY REFERENCES banks(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    ) STRICT;
  `},
  {version: 5, name: 'idempotent practice operations', sql: `
    CREATE TABLE IF NOT EXISTS practice_ops (
      uid INTEGER NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
      op TEXT NOT NULL,
      created INTEGER NOT NULL,
      PRIMARY KEY(uid, op)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS practice_ops_age ON practice_ops(created);
  `},
  {version: 6, name: 'query plans for the public catalogue and review queue', sql: `
    CREATE INDEX IF NOT EXISTS published_order ON published(created DESC, id);
    CREATE INDEX IF NOT EXISTS tickets_pending_directory ON tickets(category, state, created);
  `},
  {version: 7, name: 'mail budget counters and directory request dedupe', sql: `
    CREATE TABLE IF NOT EXISTS mail_budget (
      day TEXT NOT NULL,
      key TEXT NOT NULL,
      count INTEGER NOT NULL,
      last INTEGER NOT NULL,
      PRIMARY KEY(day, key)
    ) STRICT;
    ALTER TABLE tickets ADD COLUMN dedupe TEXT;
    CREATE INDEX IF NOT EXISTS tickets_dedupe ON tickets(dedupe, state);
  `},
  // Third acceptance round (R04, R11): one practice round on the page (its start time and own
  // identity, kept across devices, reloads and backups) maps to at most one ranking round,
  // whatever nonce a page sends. practice is '' for rounds begun on pages without an identity.
  // A separate table, so older code that inserts rounds positionally keeps working.
  {version: 8, name: 'one ranking round per practice round', sql: `
    CREATE TABLE IF NOT EXISTS ranking_practice (
      uid INTEGER NOT NULL,
      started INTEGER NOT NULL,
      practice TEXT NOT NULL DEFAULT '',
      round_id TEXT NOT NULL REFERENCES ranking_rounds(id) ON DELETE CASCADE,
      PRIMARY KEY(uid, started, practice)
    ) STRICT;
  `},
  // Fourth acceptance round (R04, 29): cleaning up expired rounds must not let the same round
  // register again. The practice link no longer disappears with its ranking round, and the
  // nonces of cleaned-up rounds are kept. Both go with the account. Old code inserts the same
  // four columns into ranking_practice, so rolling back still works.
  {version: 9, name: 'keep round identities after clean-up', sql: `
    CREATE TABLE ranking_practice_next (
      uid INTEGER NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
      started INTEGER NOT NULL,
      practice TEXT NOT NULL DEFAULT '',
      round_id TEXT NOT NULL,
      PRIMARY KEY(uid, started, practice)
    ) STRICT;
    INSERT INTO ranking_practice_next SELECT p.uid, p.started, p.practice, p.round_id FROM ranking_practice p
      WHERE p.uid IN (SELECT uid FROM users);
    DROP TABLE ranking_practice;
    ALTER TABLE ranking_practice_next RENAME TO ranking_practice;
    CREATE TABLE IF NOT EXISTS ranking_spent (
      uid INTEGER NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
      nonce TEXT NOT NULL,
      PRIMARY KEY(uid, nonce)
    ) STRICT;
  `}
];

const checksum = text => createHash('sha256').update(text).digest('hex').slice(0, 16);

export function migrate(db, steps = migrations, now = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied INTEGER NOT NULL
  ) STRICT`);
  const done = new Map(db.prepare('SELECT version,checksum FROM schema_migrations').all().map(r => [r.version, r.checksum]));
  const applied = [];
  for (const step of steps) {
    const sum = checksum(step.sql);
    if (done.has(step.version)) {
      // Version 1 tracks the evolving baseline file; later steps must never be edited.
      if (step.version > 1 && done.get(step.version) !== sum) throw Error('Migration ' + step.version + ' was changed after it ran');
      if (step.version === 1) db.exec(step.sql);
      continue;
    }
    if (step.version === 1) {
      // The baseline also sets connection pragmas, which cannot run inside a transaction.
      db.exec(step.sql);
      db.prepare('INSERT INTO schema_migrations VALUES(?,?,?,?)').run(1, step.name, sum, now());
      applied.push(1);
      continue;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(step.sql);
      if (step.check) step.check(db);
      db.prepare('INSERT INTO schema_migrations VALUES(?,?,?,?)').run(step.version, step.name, sum, now());
      db.exec('COMMIT');
      applied.push(step.version);
    } catch (error) {
      db.exec('ROLLBACK');
      error.message = 'Migration ' + step.version + ' failed: ' + error.message;
      throw error;
    }
  }
  return {applied, version: Math.max(0, ...db.prepare('SELECT version FROM schema_migrations').all().map(r => r.version))};
}

// Row counts and integrity, used before and after upgrades, restores and drills.
export function inspect(db) {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
  const counts = Object.fromEntries(tables.map(t => [t, db.prepare('SELECT count(*) AS n FROM "' + t.replaceAll('"', '""') + '"').get().n]));
  const integrity = db.prepare('PRAGMA integrity_check').all().map(r => Object.values(r)[0]);
  const foreignKeys = db.prepare('PRAGMA foreign_key_check').all();
  return {counts, integrity: integrity.join(';'), foreignKeyViolations: foreignKeys.length};
}

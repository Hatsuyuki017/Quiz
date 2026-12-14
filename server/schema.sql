PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS users (
  uid INTEGER PRIMARY KEY AUTOINCREMENT CHECK (uid BETWEEN 1 AND 999999999),
  login TEXT UNIQUE,  -- keyed digest of the normalized username
  salt BLOB,
  verifier BLOB,
  profile TEXT,
  created INTEGER,
  CHECK (uid = 1 OR (login IS NOT NULL AND profile IS NOT NULL AND verifier IS NOT NULL))
) STRICT;
-- Public sign-up can never win the owner's slot, even on an empty installation.
INSERT OR IGNORE INTO users(uid) VALUES(1);

CREATE TABLE IF NOT EXISTS sessions (
  digest TEXT PRIMARY KEY,
  uid INTEGER NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  expires INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);

CREATE TABLE IF NOT EXISTS banks (
  id TEXT PRIMARY KEY,
  uid INTEGER NOT NULL REFERENCES users(uid),
  summary TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'private' CHECK(status IN ('private','pending','approved','rejected')),
  created INTEGER NOT NULL,
  submitted INTEGER,
  feedback TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS my_banks ON banks(uid,created);
CREATE INDEX IF NOT EXISTS review_queue ON banks(status,submitted);

-- This is an independent allow-listed copy. No user ID, email or private ID is served.
CREATE TABLE IF NOT EXISTS published (
  id TEXT PRIMARY KEY,
  summary TEXT NOT NULL,
  payload TEXT NOT NULL,
  created INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS challenges (
  uid INTEGER NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify','reset')),
  digest TEXT UNIQUE NOT NULL,
  expires INTEGER NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY(uid,purpose)
) STRICT;

CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  uid INTEGER REFERENCES users(uid) ON DELETE CASCADE,
  category TEXT NOT NULL,
  content TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  reply TEXT, created INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS my_tickets ON tickets(uid,created);
CREATE INDEX IF NOT EXISTS open_tickets ON tickets(state,created);

CREATE TABLE IF NOT EXISTS practice (
  uid INTEGER PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
  revision INTEGER NOT NULL, payload TEXT NOT NULL, updated INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS question_templates (
  uid INTEGER PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
  revision INTEGER NOT NULL, payload TEXT NOT NULL, updated INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS owner_mfa (
  uid INTEGER PRIMARY KEY CHECK(uid=1) REFERENCES users(uid) ON DELETE CASCADE,
  secret TEXT NOT NULL, enabled INTEGER NOT NULL, expires INTEGER,
  last_step INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS recovery_codes (
  digest TEXT PRIMARY KEY
) STRICT;

CREATE TABLE IF NOT EXISTS bank_versions (
  bank TEXT NOT NULL REFERENCES banks(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  payload TEXT NOT NULL,
  note TEXT NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY(bank,number)
) STRICT;
CREATE TABLE IF NOT EXISTS publication_links (
  bank TEXT PRIMARY KEY REFERENCES banks(id) ON DELETE CASCADE,
  public_id TEXT UNIQUE NOT NULL REFERENCES published(id)
) STRICT;
CREATE TABLE IF NOT EXISTS public_versions (
  public_id TEXT NOT NULL REFERENCES published(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  payload TEXT NOT NULL,
  note TEXT NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY(public_id,number)
) STRICT;

CREATE TABLE IF NOT EXISTS submission_options (
  bank TEXT PRIMARY KEY REFERENCES banks(id) ON DELETE CASCADE,
  signed INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE IF NOT EXISTS credits (
  public_id TEXT PRIMARY KEY REFERENCES published(id) ON DELETE CASCADE,
  uid INTEGER NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  name TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS approved_schools (
  school TEXT NOT NULL,
  department TEXT NOT NULL,
  PRIMARY KEY(school,department)
) STRICT;

CREATE TABLE IF NOT EXISTS school_tags (
  bank TEXT PRIMARY KEY REFERENCES banks(id) ON DELETE CASCADE,
  school TEXT NOT NULL
) STRICT;

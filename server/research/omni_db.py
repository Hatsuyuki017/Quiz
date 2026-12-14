"""Local identity, session and versioned document store. No network listeners."""

from contextlib import contextmanager
from hashlib import pbkdf2_hmac, sha256
from hmac import compare_digest
from ipaddress import IPv4Address, IPv6Address
import json
import re
import secrets
import sqlite3
import time
from urllib.parse import urlsplit

SESSION_TTL = 7 * 86400
ITERATIONS = 600_000
KEYS = {"omni.blog.v1"} | {"quiz-ledger." + name + ".v1" for name in
                           ("stats", "history", "daily", "notes", "round", "prefs", "banks")}

SCHEMA = """
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE,
  salt BLOB, password_hash BLOB, iterations INTEGER,
  failures INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  CHECK(id = 'owner' OR password_hash IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash BLOB PRIMARY KEY, user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS documents (
  user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  key TEXT NOT NULL, body TEXT, version INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);
INSERT OR IGNORE INTO accounts(id, username, created_at)
VALUES ('owner', 'jzshang', strftime('%s','now'));
"""


class Problem(Exception):
    def __init__(self, code, status=400):
        super().__init__(code)
        self.code, self.status = code, status


def digest(token):
    return sha256(token.encode()).digest()


def derive(password, salt, iterations=ITERATIONS):
    if not isinstance(password, str) or len(password) > 256:
        raise Problem("invalid_password")
    return pbkdf2_hmac("sha256", password.encode(), salt, iterations)


def password_fields(password):
    if not isinstance(password, str) or len(password) < 12:
        raise Problem("invalid_password")
    salt = secrets.token_bytes(16)
    return salt, derive(password, salt), ITERATIONS


def name(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9._-]{2,40}", value):
        raise Problem("invalid_username")
    return value


def appearance(value):
    fonts = value.get("fonts")
    palette = value.get("palette")
    if (not isinstance(fonts, dict) or not isinstance(palette, str)
            or not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", palette)
            or fonts.get("zh-Hans") not in ("song", "kai", "hei", "brush")
            or fonts.get("en") not in ("ledger", "didone", "renaissance", "grotesque")
            or value.get("lang") not in ("zh", "en")):
        raise Problem("invalid_appearance", 422)
    return {"lang": value["lang"], "palette": palette,
            "fonts": {k: fonts[k] for k in ("zh-Hans", "en")}}


def valid_homepage(url):
    if url == "":
        return True
    if (not isinstance(url, str) or len(url) > 2048
            or re.search(r"[\s\\\x00-\x1f\x7f-\x9f\ud800-\udfff\ufeff]", url)
            or len(url.encode("utf-16-le")) > 4096):  # Match the browser's maxlength.
        return False
    try:
        parts = urlsplit(url)
        if parts.scheme not in ("http", "https") or not parts.hostname or parts.username is not None:
            return False
        # Accessing parts.port checks the port range. Also reject malformed IPv6 brackets.
        port = r":[0-9]+" if parts.port is not None else ""
        if not re.fullmatch(r"(?:\[[0-9a-fA-F:.]+\]|[^:\[\]]+)" + port, parts.netloc):
            return False
        if parts.netloc.startswith("["):
            IPv6Address(parts.hostname)
        else:
            host = parts.hostname.encode("idna").decode("ascii").removesuffix(".")
            labels = host.split(".")
            label = r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
            if len(host) > 253 or not all(re.fullmatch(label, part) for part in labels):
                return False
            if labels[-1].isdigit():
                IPv4Address(host)
        return True
    except ValueError:
        return False


class Database:
    def __init__(self, root):
        self.root = root
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        root.chmod(0o700)
        self.path = root / "omni.sqlite3"
        with self.connect() as db:
            self.path.chmod(0o600)
            db.executescript(SCHEMA)
            db.execute("DELETE FROM sessions WHERE expires_at <= ?", (int(time.time()),))

    @contextmanager
    def connect(self, write=False):
        db = sqlite3.connect(self.path, timeout=5)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA foreign_keys=ON")
            with db:
                if write:
                    db.execute("BEGIN IMMEDIATE")
                yield db
        finally:
            db.close()

    def user(self, token):
        with self.connect() as db:
            row = db.execute("""SELECT id, username, password_hash IS NOT NULL AS protected
                   FROM accounts WHERE (id = 'owner' AND password_hash IS NULL) OR
                   id = (SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>?)""",
                             (digest(token), int(time.time()))).fetchone()
            if row:
                return dict(id=row["id"], username=row["username"], owner=row["id"] == "owner",
                            protected=bool(row["protected"]))

    @staticmethod
    def issue(db, uid, old):
        token = secrets.token_urlsafe(32)
        now = int(time.time())
        db.execute("DELETE FROM sessions WHERE token_hash=? OR expires_at<=?", (digest(old), now))
        db.execute("INSERT INTO sessions VALUES(?,?,?)", (digest(token), uid, now + SESSION_TTL))
        return token

    def logout(self, token):
        with self.connect() as db:
            db.execute("DELETE FROM sessions WHERE token_hash=?", (digest(token),))

    def authenticate(self, username, password, old, replacement=None, uid=None):
        """Check a password and rotate the session. Only the owner can claim an unset password."""
        username = name(username)
        now = int(time.time())
        with self.connect(write=True) as db:
            account = db.execute("SELECT * FROM accounts WHERE username=?", (username,)).fetchone()
            if account and account["locked_until"] > now:
                raise Problem("too_many_attempts", 429)
            if not account or (uid is not None and account["id"] != uid):
                derive(password, bytes(16))
                raise Problem("bad_credentials", 401)
            if account["password_hash"] is None:
                valid = uid == "owner" and replacement is not None
            else:
                valid = compare_digest(account["password_hash"],
                                       derive(password, account["salt"], account["iterations"]))
            if valid:
                key = account["id"]
                if replacement is not None:
                    db.execute("UPDATE accounts SET salt=?,password_hash=?,iterations=? WHERE id=?",
                               (*password_fields(replacement), key))
                    db.execute("DELETE FROM sessions WHERE user_id=?", (key,))
                db.execute("UPDATE accounts SET failures=0,locked_until=0 WHERE id=?", (key,))
                return self.issue(db, key, old)
            if account["password_hash"] is not None:
                attempts = account["failures"] + 1
                db.execute("UPDATE accounts SET failures=?,locked_until=? WHERE id=?",
                           (attempts % 5, now + 60 if attempts >= 5 else 0, account["id"]))
        # Commit the throttle before returning the error.
        raise Problem("bad_credentials", 401)

    def create_member(self, actor, username, password):
        if not actor["owner"] or not actor["protected"]:
            raise Problem("forbidden", 403)
        fields = name(username), *password_fields(password)
        try:
            with self.connect() as db:
                db.execute("""INSERT INTO accounts(id,username,salt,password_hash,iterations,created_at)
                              VALUES(?,?,?,?,?,?)""", (secrets.token_hex(16), *fields, int(time.time())))
        except sqlite3.IntegrityError:
            raise Problem("username_taken", 409) from None

    def get_appearance(self, uid):
        with self.connect() as db:
            row = db.execute("SELECT body FROM documents WHERE user_id=? AND key='appearance'", (uid,)).fetchone()
            return json.loads(row["body"]) if row else None

    def get_homepage(self, uid):
        with self.connect() as db:
            row = db.execute("SELECT body,version FROM documents WHERE user_id=? AND key='homepage'", (uid,)).fetchone()
            return {"url": json.loads(row["body"]), "version": row["version"]} if row else {"url": "", "version": 0}

    def save_homepage(self, uid, data):
        if (not isinstance(data, dict) or set(data) != {"url", "version"}
                or type(data["version"]) is not int or data["version"] < 0 or not valid_homepage(data["url"])):
            raise Problem("invalid_homepage", 422)
        item = {"body": json.dumps(data["url"]), "version": data["version"]}
        versions = self.save(uid, {"homepage": item}, settings=True)
        return {"url": data["url"], "version": versions["homepage"]}

    def documents(self, uid):
        with self.connect() as db:
            return {r["key"]: {"body": r["body"], "version": r["version"]}
                    for r in db.execute("SELECT * FROM documents WHERE user_id=?", (uid,)) if r["key"] in KEYS}

    def save(self, uid, changes, *, settings=False):
        """Compare versions as a batch. Retain tombstones to reject stale recreations."""
        versions = {}
        with self.connect(write=True) as db:
            for key, item in changes.items():
                if not isinstance(item, dict) or key not in ({"appearance", "homepage"} if settings else KEYS):
                    raise Problem("invalid_document", 422)
                body = item.get("body")
                if body is not None:
                    if not isinstance(body, str):
                        raise Problem("invalid_document", 422)
                    json.loads(body)
                current = db.execute("SELECT version FROM documents WHERE user_id=? AND key=?", (uid, key)).fetchone()
                version = current["version"] if current else 0
                if key != "appearance" and ("body" not in item or version != item.get("version")):
                    raise Problem("conflict", 409)
                versions[key] = version + 1
                db.execute("""INSERT OR REPLACE INTO documents(user_id,key,body,version,updated_at)
                              VALUES(?,?,?,?,?)""", (uid, key, body, version + 1, int(time.time())))
        return versions

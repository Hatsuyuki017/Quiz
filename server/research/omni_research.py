"""Research workspace store: literature, notes, documents, ink, notebooks and files.

Everything lives in the same SQLite database as the Omni accounts. Each row carries
the owner's account ID and every query filters by it, so accounts never see each
other's items, files or reading positions. Large binary files (PDFs, images,
Goodnotes exports, data) are content-addressed on disk per account and are never
stored inside JSON documents.
"""

import hashlib
import io
import json
import os
import re
import secrets
import sqlite3
import tempfile
import time
import zipfile
from pathlib import Path

from omni_db import Problem

SCHEMA_VERSION = 3
KINDS = {
    # kind: (maximum JSON body bytes, keep revision history)
    "paper": (512 * 1024, True),
    "project": (64 * 1024, False),
    "attachment": (64 * 1024, False),
    "annotation": (256 * 1024, False),
    "note": (4 * 1024 * 1024, True),
    "doc": (4 * 1024 * 1024, True),
    "ink": (12 * 1024 * 1024, True),
    "notebook": (24 * 1024 * 1024, True),
    "template": (256 * 1024, False),
}
# Short lists are returned with their bodies. Long documents are listed by metadata.
INLINE = {"paper", "project", "attachment", "annotation", "template"}
HISTORY_LIMIT = 40
# Saves that belong to one notebook run carry the same body.saveRun. The version before the
# run is kept in the history, the run's intermediate saves replace one another, and the
# final save is the current version (P1-07: every output save of a long run used to add a
# full revision, filling the cloud database).
SAVE_RUN = re.compile(r"[A-Za-z0-9_-]{1,64}")
MAX_FILE = 512 * 1024 * 1024
# Resumable uploads: each PUT carries at most one chunk; unfinished uploads expire after a day.
CHUNK_LIMIT = 4 * 1024 * 1024
UPLOAD_TTL = 24 * 3600
UPLOAD_ID = re.compile(r"[A-Za-z0-9_-]{16,64}")
ITEM_ID = re.compile(r"[A-Za-z0-9_-]{8,64}")
SHA = re.compile(r"[0-9a-f]{64}")
MIME = re.compile(r"[a-z0-9.+-]{1,40}/[a-z0-9.+-]{1,80}")
EXPORT_FORMAT = "omni-research"
# One backup file: the cloud accepts 52 MiB per backup request; 1 MiB is left for ZIP headers.
BACKUP_VOLUME_BYTES = 51 * 1024 * 1024


def backup_volumes(manifest_bytes, sizes, limit):
    """Split files into backup volumes of at most `limit` bytes each, the manifest in the first.
    Deterministic for the same library (largest files first, then by hash)."""
    order = sorted(sizes, key=lambda sha: (-sizes[sha], sha))
    # Room for the per-volume fields of a multi-volume manifest and the ZIP headers.
    overhead = 4096 + 160 * len(sizes)
    if limit is None or manifest_bytes + sum(sizes.values()) + overhead <= limit:
        return [order]
    volumes, room = [[]], [limit - manifest_bytes - overhead]
    for sha in order:
        for index, left in enumerate(room):
            if sizes[sha] + 512 <= left:
                volumes[index].append(sha)
                room[index] -= sizes[sha] + 512
                break
        else:
            if sizes[sha] + 4096 > limit:
                raise Problem("size_limit", 413)
            volumes.append([sha])
            room.append(limit - 4096 - sizes[sha] - 512)
    return volumes

SCHEMA = """
CREATE TABLE IF NOT EXISTS research_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS research_items (
  user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  id TEXT NOT NULL, kind TEXT NOT NULL, parent_id TEXT, title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL, version INTEGER NOT NULL CHECK(version > 0),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS research_items_parent ON research_items(user_id, parent_id);
CREATE INDEX IF NOT EXISTS research_items_kind ON research_items(user_id, kind, updated_at);
CREATE TABLE IF NOT EXISTS research_revisions (
  user_id TEXT NOT NULL, item_id TEXT NOT NULL, version INTEGER NOT NULL,
  title TEXT NOT NULL, body TEXT NOT NULL, saved_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, item_id, version),
  FOREIGN KEY (user_id, item_id) REFERENCES research_items(user_id, id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS research_links (
  user_id TEXT NOT NULL, src TEXT NOT NULL, dst TEXT NOT NULL,
  PRIMARY KEY (user_id, src, dst),
  FOREIGN KEY (user_id, src) REFERENCES research_items(user_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS research_links_dst ON research_links(user_id, dst);
CREATE TABLE IF NOT EXISTS research_files (
  user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  sha256 TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, sha256)
);
CREATE TABLE IF NOT EXISTS research_positions (
  user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  target TEXT NOT NULL, body TEXT NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, target)
);
CREATE VIRTUAL TABLE IF NOT EXISTS research_fts USING fts5(
  user_id UNINDEXED, id UNINDEXED, kind UNINDEXED, title, content, tokenize='trigram'
);
"""



# The search index is derived data: it can always be rebuilt from research_items. It must
# never make the library itself unreadable, so it is written inside savepoints and kept under
# a size ceiling (cloud libraries live in a fixed-size database). An item whose text does not
# fit is indexed by title only and listed in research_search_gaps; search reports the gap and
# the full text is indexed again when the item is saved or the index is rebuilt with room.
SEARCH_GAPS = """CREATE TABLE IF NOT EXISTS research_search_gaps (
  user_id TEXT NOT NULL, id TEXT NOT NULL, reason TEXT NOT NULL, PRIMARY KEY (user_id, id))"""


def _db_bytes(db):
    """Bytes of the database file in use (free pages excluded)."""
    page = db.execute("PRAGMA page_size").fetchone()[0]
    return (db.execute("PRAGMA page_count").fetchone()[0] - db.execute("PRAGMA freelist_count").fetchone()[0]) * page


def _full(exc):
    return getattr(exc, "sqlite_errorcode", None) == 13 or "full" in str(exc)


def index_text(db, uid, item_id, kind, title, text, ceiling=None):
    """(Re)index one item. Returns True when its full text is searchable, False when only its title is."""
    db.execute("DELETE FROM research_fts WHERE user_id=? AND id=?", (uid, item_id))
    db.execute("DELETE FROM research_search_gaps WHERE user_id=? AND id=?", (uid, item_id))
    insert = "INSERT INTO research_fts(user_id,id,kind,title,content) VALUES(?,?,?,?,?)"
    if not ceiling or _db_bytes(db) < ceiling:
        db.execute("SAVEPOINT search_item")
        try:
            db.execute(insert, (uid, item_id, kind, title, text))
            if not ceiling or _db_bytes(db) <= ceiling:
                db.execute("RELEASE search_item")
                return True
        except sqlite3.OperationalError as exc:
            if not _full(exc):
                db.execute("ROLLBACK TO search_item")
                db.execute("RELEASE search_item")
                raise
        db.execute("ROLLBACK TO search_item")
        db.execute("RELEASE search_item")
    # No room for the full text: keep the item findable by title and record the gap.
    db.execute("SAVEPOINT search_title")
    try:
        db.execute(insert, (uid, item_id, kind, title, ""))
        db.execute("INSERT OR REPLACE INTO research_search_gaps VALUES(?,?,?)", (uid, item_id, "space"))
        db.execute("RELEASE search_title")
    except sqlite3.OperationalError as exc:
        db.execute("ROLLBACK TO search_title")
        db.execute("RELEASE search_title")
        if not _full(exc):
            raise
    return False


def rebuild_search_index(db, ceiling=None, uid=None):
    """Re-extract the search text of every item (of one account, or all). Safe to run any number
    of times; never fails for lack of space. Small items first, so the most items stay searchable."""
    db.execute(SEARCH_GAPS)
    scope, args = ("WHERE user_id=?", (uid,)) if uid else ("", ())
    db.execute(f"DELETE FROM research_fts {scope}", args)
    db.execute(f"DELETE FROM research_search_gaps {scope}", args)
    rows = db.execute(f"SELECT user_id, id, kind, title, body FROM research_items {scope}"
                      " ORDER BY length(body), id", args)
    missing = 0
    for row in rows.fetchall():
        try:
            body = json.loads(row["body"])
        except ValueError:
            body = {}
        text = text_of(row["kind"], row["title"], body if isinstance(body, dict) else {})
        if not index_text(db, row["user_id"], row["id"], row["kind"], row["title"], text, ceiling):
            missing += 1
    return missing


UPLOADS = """
CREATE TABLE IF NOT EXISTS research_uploads (
  user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  id TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT NOT NULL,
  received INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS research_uploads_sha ON research_uploads(user_id, sha256, size);
CREATE TABLE IF NOT EXISTS research_upload_parts (
  user_id TEXT NOT NULL, upload_id TEXT NOT NULL, start INTEGER NOT NULL, length INTEGER NOT NULL,
  PRIMARY KEY (user_id, upload_id, start),
  FOREIGN KEY (user_id, upload_id) REFERENCES research_uploads(user_id, id) ON DELETE CASCADE
)
"""


class Detailed(Problem):
    """A problem whose reply carries extra fields (for example how many backup volumes are needed)."""
    def __init__(self, code, status, **detail):
        super().__init__(code, status)
        self.detail = detail


class UploadOffset(Problem):
    """A chunk did not start where the server's copy ends. The reply carries the current offset."""
    def __init__(self, offset):
        super().__init__("offset_mismatch", 409)
        self.detail = {"offset": offset}


class LocalObjects:
    """Default object store: one file per object, root/<account>/<key[:2]>/<key>, mode 0600.

    The interface (put, get, delete, exists, size) is what the research store needs from a
    backend; keys are SHA-256 hex digests of the content, so objects are immutable and an
    object store such as S3 or R2 could implement the same five calls.
    """
    def __init__(self, root):
        self.root = root

    def path(self, uid, key):
        return self.root / uid / key[:2] / key

    def put(self, uid, key, source):
        """Store bytes, or move a finished, fsynced temporary file into place. Atomic; an existing
        object is kept (same key, same content)."""
        target = self.path(uid, key)
        target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        if isinstance(source, (bytes, bytearray)):
            with tempfile.NamedTemporaryFile(dir=target.parent, delete=False, prefix=".object-") as tmp:
                tmp.write(source)
                tmp.flush()
                os.fsync(tmp.fileno())
            source = tmp.name
        try:
            if not target.exists():
                os.replace(source, target)
                target.chmod(0o600)
        finally:
            Path(source).unlink(missing_ok=True)

    def get(self, uid, key):
        return self.path(uid, key).open("rb")

    def delete(self, uid, key):
        self.path(uid, key).unlink(missing_ok=True)

    def exists(self, uid, key):
        return self.path(uid, key).is_file()

    def size(self, uid, key):
        return self.path(uid, key).stat().st_size


# Ordered migrations. Each runs once inside the opening transaction and bumps research_meta.schema.
# A string is a list of SQL statements; a callable receives the connection.
MIGRATIONS = {
    1: SCHEMA,
    # 2: notebook cells, arXiv-prefixed IDs and the other new search text reach existing libraries.
    2: rebuild_search_index,
    # 3: resumable uploads (sessions and, for stores that keep chunks separately, their parts).
    3: UPLOADS,
}


def now():
    return int(time.time())


# An uploaded file that nothing refers to yet is kept this long (seconds): another window may
# be about to save the note or attachment that uses it. Clean-up never removes newer files.
FILE_GRACE = 24 * 3600
SHA_IN_TEXT = re.compile(r"[0-9a-f]{64}")


def new_id():
    return secrets.token_urlsafe(12)


def text_of(kind, title, body):
    """Plain text for the search index. Never executed or rendered."""
    parts = [title]
    if kind == "paper":
        for key in ("authors", "abstract", "doi", "arxiv", "venue", "year", "tags", "keywords", "citekey", "fulltext"):
            value = body.get(key)
            if isinstance(value, list):
                parts.extend(str(v) for v in value)
            elif value is not None:
                parts.append(str(value))
        # "arXiv:1706.03762" is how people quote preprints; index that form too (without vN).
        arxiv = re.fullmatch(r"(?:arxiv:)?(\d{4}\.\d{4,5}|[a-z.-]+/\d{7})(?:v\d+)?", str(body.get("arxiv") or "").strip(), re.I)
        if arxiv:
            parts.append("arXiv:" + arxiv.group(1))
    elif kind in ("note", "doc", "template"):
        parts.append(str(body.get("text", "")))
    elif kind == "notebook":
        # Notebooks keep the .ipynb document under body.notebook (older drafts: body.cells).
        # Only cell sources (code, Markdown, raw) are indexed; outputs are left out on purpose,
        # since they can be large, binary or noisy and are regenerated by running the cells.
        nb = body.get("notebook") if isinstance(body.get("notebook"), dict) else body
        cells = nb.get("cells") if isinstance(nb.get("cells"), list) else []
        for cell in cells:
            if isinstance(cell, dict):
                source = cell.get("source", "")
                parts.append("".join(str(x) for x in source) if isinstance(source, list) else str(source))
    elif kind == "annotation":
        parts.extend(str(body.get(k, "")) for k in ("quote", "comment"))
    elif kind == "attachment":
        parts.append(str(body.get("name", "")))
    return "\n".join(p for p in parts if p)[:200_000]


def links_of(body):
    links = body.get("links", [])
    if not isinstance(links, list):
        raise Problem("invalid_links", 422)
    return {x for x in links if isinstance(x, str) and ITEM_ID.fullmatch(x)}


class Research:
    # Largest database size (bytes) the search index may grow it to; None: no ceiling.
    INDEX_CEILING = None
    # Migrations that only rebuild derived data. They run with the index ceiling and never
    # block opening a library; the others must succeed or the whole upgrade is rolled back.
    DERIVED = {2}

    def __init__(self, database):
        self.db = database
        self.files_root = database.root / "research"
        self.files_root.mkdir(mode=0o700, exist_ok=True)
        self.objects = LocalObjects(self.files_root)
        with database.connect(write=True) as db:
            db.execute("CREATE TABLE IF NOT EXISTS research_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            row = db.execute("SELECT value FROM research_meta WHERE key='schema'").fetchone()
            current = int(row["value"]) if row else 0
            if current > SCHEMA_VERSION:
                raise RuntimeError("Omni research schema is newer than this program")
            db.execute(SEARCH_GAPS)
            for version in sorted(MIGRATIONS):
                if version > current:
                    step = MIGRATIONS[version]
                    if version in self.DERIVED:
                        step(db, self.INDEX_CEILING)
                    elif callable(step):
                        step(db)
                    else:
                        for statement in step.split(";\n"):
                            if statement.strip():
                                db.execute(statement)
                    db.execute("INSERT OR REPLACE INTO research_meta VALUES('schema', ?)", (str(version),))
            # The schema an existing library had before this program upgraded it (0: new library).
            self.upgraded_from = current if current < SCHEMA_VERSION else None

    # ---------- items ----------

    @staticmethod
    def _row(row, full=True):
        item = {"id": row["id"], "kind": row["kind"], "parent": row["parent_id"], "title": row["title"],
                "version": row["version"], "created": row["created_at"], "updated": row["updated_at"]}
        if row["deleted_at"]:
            item["deleted"] = row["deleted_at"]
        if full or row["kind"] in INLINE:
            item["body"] = json.loads(row["body"])
        else:
            body = json.loads(row["body"])
            item["meta"] = {k: body[k] for k in ("tags", "template", "format", "links", "kernel", "attachment", "mode")
                            if k in body}
            item["size"] = len(row["body"])
            item["excerpt"] = text_of(row["kind"], "", body)[:180]
        return item

    def list(self, uid, trash=False):
        with self.db.connect() as db:
            rows = db.execute("SELECT * FROM research_items WHERE user_id=? AND (deleted_at IS NULL) = ?"
                              " ORDER BY updated_at DESC", (uid, 0 if trash else 1)).fetchall()
            links = db.execute("SELECT src, dst FROM research_links WHERE user_id=?", (uid,)).fetchall()
        return {"items": [self._row(r, False) for r in rows],
                "links": [[r["src"], r["dst"]] for r in links], "schema": SCHEMA_VERSION,
                "search": self.search_state(uid)}

    def get(self, uid, item_id):
        with self.db.connect() as db:
            row = db.execute("SELECT * FROM research_items WHERE user_id=? AND id=?", (uid, item_id)).fetchone()
            if not row:
                raise Problem("not_found", 404)
            item = self._row(row)
            item["backlinks"] = [r["src"] for r in db.execute(
                "SELECT l.src FROM research_links l JOIN research_items i ON i.user_id=l.user_id AND i.id=l.src"
                " WHERE l.user_id=? AND l.dst=? AND i.deleted_at IS NULL", (uid, item_id))]
        return item

    def _validate(self, db, uid, item_id, data):
        if not ITEM_ID.fullmatch(item_id or ""):
            raise Problem("invalid_id", 422)
        kind, body, title, parent = data.get("kind"), data.get("body"), data.get("title", ""), data.get("parent")
        if kind not in KINDS or not isinstance(body, dict) or not isinstance(title, str) or len(title) > 1000:
            raise Problem("invalid_item", 422)
        raw = json.dumps(body, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        if len(raw.encode()) > KINDS[kind][0]:
            raise Problem("item_too_large", 413)
        if parent is not None:
            if not isinstance(parent, str) or parent == item_id or not db.execute(
                    "SELECT 1 FROM research_items WHERE user_id=? AND id=?", (uid, parent)).fetchone():
                raise Problem("invalid_parent", 422)
            # Refuse cycles in the project tree.
            seen, cursor = {item_id}, parent
            while cursor:
                if cursor in seen:
                    raise Problem("invalid_parent", 422)
                seen.add(cursor)
                row = db.execute("SELECT parent_id FROM research_items WHERE user_id=? AND id=?",
                                 (uid, cursor)).fetchone()
                cursor = row["parent_id"] if row else None
        if kind == "attachment":
            sha = body.get("sha256")
            if not isinstance(sha, str) or not SHA.fullmatch(sha) or not db.execute(
                    "SELECT 1 FROM research_files WHERE user_id=? AND sha256=?", (uid, sha)).fetchone():
                raise Problem("missing_file", 422)
        return kind, title.strip(), parent, raw, links_of(body)

    def save(self, uid, item_id, data):
        """Create (version 0) or update an item. Stale versions are rejected, never merged."""
        expected = data.get("version")
        if not isinstance(expected, int) or expected < 0:
            raise Problem("version_required", 428)
        with self.db.connect(write=True) as db:
            kind, title, parent, raw, links = self._validate(db, uid, item_id, data)
            current = db.execute("SELECT * FROM research_items WHERE user_id=? AND id=?", (uid, item_id)).fetchone()
            version = current["version"] if current else 0
            if version != expected:
                raise Problem("conflict", 409)
            if current and current["kind"] != kind:
                raise Problem("kind_mismatch", 422)
            stamp = now()
            if current and KINDS[kind][1] and current["body"] != raw and not self._same_run(current["body"], raw):
                db.execute("INSERT OR REPLACE INTO research_revisions VALUES(?,?,?,?,?,?)",
                           (uid, item_id, version, current["title"], current["body"], current["updated_at"]))
                self._trim_history(db, uid, item_id)
            db.execute("""INSERT INTO research_items(user_id,id,kind,parent_id,title,body,version,created_at,updated_at)
                          VALUES(?,?,?,?,?,?,?,?,?)
                          ON CONFLICT(user_id,id) DO UPDATE SET parent_id=excluded.parent_id, title=excluded.title,
                          body=excluded.body, version=excluded.version, updated_at=excluded.updated_at,
                          deleted_at=NULL""",
                       (uid, item_id, kind, parent, title, raw, version + 1, stamp, stamp))
            self._index(db, uid, item_id, kind, title, json.loads(raw), links)
        return {"id": item_id, "version": version + 1, "updated": stamp}

    @staticmethod
    def _same_run(old_raw, new_raw):
        """Both versions are saves of the same notebook run (see SAVE_RUN)."""
        if '"saveRun"' not in new_raw or '"saveRun"' not in old_raw:
            return False
        run = json.loads(new_raw).get("saveRun")
        return isinstance(run, str) and bool(SAVE_RUN.fullmatch(run)) and json.loads(old_raw).get("saveRun") == run

    # History is bounded by count and by bytes: per item (the newest revision is always kept,
    # whatever its size) and, where the library has a fixed size, for the whole account.
    HISTORY_ITEM_BYTES = 64 * 1024 * 1024
    HISTORY_TOTAL_BYTES = None

    def _trim_history(self, db, uid, item_id):
        rows = db.execute("SELECT version, length(body) AS size FROM research_revisions WHERE user_id=? AND item_id=?"
                          " ORDER BY version DESC", (uid, item_id)).fetchall()
        total, drop = 0, []
        for i, row in enumerate(rows):
            total += row["size"]
            if i and (i >= HISTORY_LIMIT or total > self.HISTORY_ITEM_BYTES):
                drop.append(row["version"])
        db.executemany("DELETE FROM research_revisions WHERE user_id=? AND item_id=? AND version=?",
                       [(uid, item_id, v) for v in drop])
        if self.HISTORY_TOTAL_BYTES is None:
            return
        # Oldest first across the account, never an item's newest revision.
        total = db.execute("SELECT coalesce(sum(length(body)),0) FROM research_revisions WHERE user_id=?", (uid,)).fetchone()[0]
        if total <= self.HISTORY_TOTAL_BYTES:
            return
        for row in db.execute("""SELECT r.item_id, r.version, length(r.body) AS size FROM research_revisions r
                WHERE r.user_id=? AND r.version < (SELECT max(version) FROM research_revisions x
                                                   WHERE x.user_id=r.user_id AND x.item_id=r.item_id)
                ORDER BY r.saved_at, r.version""", (uid,)).fetchall():
            if total <= self.HISTORY_TOTAL_BYTES:
                break
            db.execute("DELETE FROM research_revisions WHERE user_id=? AND item_id=? AND version=?", (uid, row["item_id"], row["version"]))
            total -= row["size"]

    def _index(self, db, uid, item_id, kind, title, body, links):
        index_text(db, uid, item_id, kind, title, text_of(kind, title, body), self.INDEX_CEILING)
        db.execute("DELETE FROM research_links WHERE user_id=? AND src=?", (uid, item_id))
        db.executemany("INSERT OR IGNORE INTO research_links VALUES(?,?,?)", [(uid, item_id, x) for x in links])

    def _subtree(self, db, uid, item_id):
        ids, frontier = [item_id], [item_id]
        while frontier:
            marks = ",".join("?" * len(frontier))
            frontier = [r["id"] for r in db.execute(
                f"SELECT id FROM research_items WHERE user_id=? AND parent_id IN ({marks})", (uid, *frontier))
                if r["id"] not in ids]
            ids.extend(frontier)
        return ids

    def trash(self, uid, item_id, restore=False):
        """Move an item and its children to the trash, or bring them back."""
        with self.db.connect(write=True) as db:
            row = db.execute("SELECT deleted_at FROM research_items WHERE user_id=? AND id=?", (uid, item_id)).fetchone()
            if not row:
                raise Problem("not_found", 404)
            ids = self._subtree(db, uid, item_id)
            marks = ",".join("?" * len(ids))
            if restore:
                stamp = row["deleted_at"]
                db.execute(f"UPDATE research_items SET deleted_at=NULL WHERE user_id=? AND id IN ({marks})"
                           " AND deleted_at=?", (uid, *ids, stamp))
            else:
                db.execute(f"UPDATE research_items SET deleted_at=? WHERE user_id=? AND id IN ({marks})"
                           " AND deleted_at IS NULL", (now(), uid, *ids))
        return {"ids": ids}

    def purge(self, uid, item_id):
        """Permanently delete a trashed item tree. Files remain until no attachment uses them."""
        with self.db.connect(write=True) as db:
            row = db.execute("SELECT deleted_at FROM research_items WHERE user_id=? AND id=?", (uid, item_id)).fetchone()
            if not row or not row["deleted_at"]:
                raise Problem("not_in_trash", 409)
            ids = self._subtree(db, uid, item_id)
            marks = ",".join("?" * len(ids))
            # Only files these items referred to are candidates for removal (P1-04: an
            # account-wide clean-up here deleted another window's freshly uploaded image).
            used = set()
            for row in db.execute(f"SELECT body FROM research_items WHERE user_id=? AND id IN ({marks}) UNION ALL "
                                  f"SELECT body FROM research_revisions WHERE user_id=? AND item_id IN ({marks})",
                                  (uid, *ids, uid, *ids)):
                used.update(SHA_IN_TEXT.findall(row["body"]))
            db.execute(f"DELETE FROM research_fts WHERE user_id=? AND id IN ({marks})", (uid, *ids))
            db.execute(f"DELETE FROM research_search_gaps WHERE user_id=? AND id IN ({marks})", (uid, *ids))
            db.execute(f"DELETE FROM research_positions WHERE user_id=? AND target IN ({marks})", (uid, *ids))
            db.execute(f"DELETE FROM research_items WHERE user_id=? AND id IN ({marks})", (uid, *ids))
        self.collect(uid, used)
        return {"ids": ids}

    def history(self, uid, item_id, version=None):
        with self.db.connect() as db:
            if not db.execute("SELECT 1 FROM research_items WHERE user_id=? AND id=?", (uid, item_id)).fetchone():
                raise Problem("not_found", 404)
            if version is None:
                return [{"version": r["version"], "title": r["title"], "saved": r["saved_at"], "size": len(r["body"])}
                        for r in db.execute("SELECT * FROM research_revisions WHERE user_id=? AND item_id=?"
                                            " ORDER BY version DESC", (uid, item_id))]
            row = db.execute("SELECT * FROM research_revisions WHERE user_id=? AND item_id=? AND version=?",
                             (uid, item_id, version)).fetchone()
            if not row:
                raise Problem("not_found", 404)
            return {"version": row["version"], "title": row["title"], "body": json.loads(row["body"]),
                    "saved": row["saved_at"]}

    @staticmethod
    def search_terms(query):
        """Split a query into terms: whitespace separates, "double quotes" keep a phrase together."""
        terms = []
        for phrase, word in re.findall(r'"([^"]*)"|(\S+)', (query or "")[:200]):
            term = " ".join((phrase or word.replace('"', "")).split())
            if term and term not in terms:
                terms.append(term)
        return terms[:12]

    def search(self, uid, query, kinds=None):
        """Every term must match (AND). Terms of three or more characters use the trigram index
        as an exact phrase; shorter ones (α, 机器) use LIKE with %, _ and \\ escaped."""
        terms = self.search_terms(query)
        if not terms:
            return []
        long = [t for t in terms if len(t) >= 3]
        where, args = ["f.user_id=?", "i.deleted_at IS NULL"], [uid]
        if long:
            where.append("research_fts MATCH ?")
            args.append("{title content}: " + " AND ".join('"' + t.replace('"', '""') + '"' for t in long))
        for term in terms:
            if len(term) < 3:
                like = "%" + term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
                where.append("(f.title LIKE ? ESCAPE '\\' OR f.content LIKE ? ESCAPE '\\')")
                args.extend((like, like))
        if kinds:
            kinds = sorted(k for k in kinds if k in KINDS)
            if not kinds:
                return []
            where.append("f.kind IN (%s)" % ",".join("?" * len(kinds)))
            args.extend(kinds)
        snippet = "snippet(research_fts, 4, '[', ']', '…', 16)" if long else "substr(f.content, 1, 120)"
        with self.db.connect() as db:
            rows = db.execute(f"""SELECT f.id, f.kind, f.title, {snippet} AS snip
                       FROM research_fts f JOIN research_items i ON i.user_id=f.user_id AND i.id=f.id
                       WHERE {" AND ".join(where)} {"ORDER BY rank" if long else ""} LIMIT 100""", args).fetchall()
        return [{"id": r["id"], "kind": r["kind"], "title": r["title"], "snippet": r["snip"]} for r in rows]

    def search_state(self, uid):
        """How complete the search index is: items indexed by title only, for lack of space."""
        with self.db.connect() as db:
            missing = db.execute("SELECT count(*) FROM research_search_gaps g JOIN research_items i"
                                 " ON i.user_id=g.user_id AND i.id=g.id WHERE g.user_id=? AND i.deleted_at IS NULL",
                                 (uid,)).fetchone()[0]
        return {"missing": missing, "complete": missing == 0}

    def rebuild_search(self, uid):
        """Rebuild one account's index now (for example after freeing space)."""
        with self.db.connect(write=True) as db:
            rebuild_search_index(db, self.INDEX_CEILING, uid)
        return self.search_state(uid)

    def usage(self, uid):
        """Stored attachment bytes and the limits that apply to this account (None: no limit)."""
        with self.db.connect() as db:
            count, used = db.execute("SELECT count(*), coalesce(sum(size), 0) FROM research_files WHERE user_id=?",
                                     (uid,)).fetchone()
            pending = db.execute("SELECT coalesce(sum(size), 0) FROM research_uploads WHERE user_id=?",
                                 (uid,)).fetchone()[0]
        return {"file_limit": MAX_FILE, "files_used": used, "files_limit": None, "files": count,
                "files_count_limit": None, "uploads_pending": pending, "chunk": CHUNK_LIMIT}

    # ---------- reading positions ----------

    def positions(self, uid):
        with self.db.connect() as db:
            return {r["target"]: {**json.loads(r["body"]), "updated": r["updated_at"]} for r in db.execute(
                "SELECT target, body, updated_at FROM research_positions WHERE user_id=?", (uid,))}

    def position(self, uid, target, value=None):
        if not ITEM_ID.fullmatch(target or ""):
            raise Problem("invalid_id", 422)
        with self.db.connect(write=value is not None) as db:
            if value is None:
                row = db.execute("SELECT body, updated_at FROM research_positions WHERE user_id=? AND target=?",
                                 (uid, target)).fetchone()
                return {**json.loads(row["body"]), "updated": row["updated_at"]} if row else {}
            if not isinstance(value, dict):
                raise Problem("invalid_position", 422)
            clean = {k: value[k] for k in ("page", "top", "left", "zoom", "mode", "ratio")
                     if isinstance(value.get(k), (int, float, str)) and not isinstance(value.get(k), bool)}
            if not db.execute("SELECT 1 FROM research_items WHERE user_id=? AND id=?", (uid, target)).fetchone():
                raise Problem("not_found", 404)
            db.execute("INSERT OR REPLACE INTO research_positions VALUES(?,?,?,?)",
                       (uid, target, json.dumps(clean), now()))
            return clean

    # ---------- files ----------

    def file_path(self, uid, sha):
        return self.objects.path(uid, sha)

    def store(self, uid, stream, size, mime):
        """Stream an upload to disk while hashing it. Identical bytes are stored once per account."""
        if not MIME.fullmatch(mime or ""):
            mime = "application/octet-stream"
        if not 0 < size <= MAX_FILE:
            raise Problem("size_limit", 413)
        folder = self.files_root / uid
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        digest = hashlib.sha256()
        tmp = tempfile.NamedTemporaryFile(dir=folder, delete=False, prefix=".upload-")
        try:
            with tmp:
                remaining = size
                head = b""
                while remaining:
                    chunk = stream.read(min(1 << 20, remaining))
                    if not chunk:
                        raise Problem("incomplete")
                    if len(head) < 8:
                        head += chunk[:8]
                    digest.update(chunk)
                    tmp.write(chunk)
                    remaining -= len(chunk)
                tmp.flush()
                os.fsync(tmp.fileno())
            if mime == "application/pdf" and not head.startswith(b"%PDF-"):
                raise Problem("not_a_pdf", 422)
            sha = digest.hexdigest()
            self.objects.put(uid, sha, tmp.name)
            with self.db.connect(write=True) as db:
                # Uploading bytes the account already holds renews their grace period (FILE_GRACE).
                db.execute("INSERT INTO research_files VALUES(?,?,?,?,?) ON CONFLICT(user_id, sha256)"
                           " DO UPDATE SET created_at=excluded.created_at", (uid, sha, size, mime, now()))
            return {"sha256": sha, "size": size, "mime": mime}
        finally:
            Path(tmp.name).unlink(missing_ok=True)

    def open_file(self, uid, sha):
        if not SHA.fullmatch(sha or ""):
            raise Problem("not_found", 404)
        with self.db.connect() as db:
            row = db.execute("SELECT size, mime FROM research_files WHERE user_id=? AND sha256=?", (uid, sha)).fetchone()
        if not row or not self.objects.exists(uid, sha):
            raise Problem("not_found", 404)
        return self.objects.path(uid, sha), row["size"], row["mime"]

    def file_list(self, uid):
        """Every stored file with its size and the items that refer to it (for the storage panel)."""
        with self.db.connect() as db:
            files = db.execute("SELECT sha256, size, mime, created_at FROM research_files WHERE user_id=?"
                               " ORDER BY size DESC", (uid,)).fetchall()
            result = []
            for f in files:
                refs = db.execute("SELECT id, kind, title, parent_id, deleted_at FROM research_items"
                                  " WHERE user_id=? AND instr(body, ?) > 0 ORDER BY deleted_at IS NOT NULL, updated_at DESC"
                                  " LIMIT 20", (uid, f["sha256"])).fetchall()
                result.append({"sha256": f["sha256"], "size": f["size"], "mime": f["mime"], "created": f["created_at"],
                               "refs": [{"id": r["id"], "kind": r["kind"], "title": r["title"], "parent": r["parent_id"],
                                         **({"deleted": r["deleted_at"]} if r["deleted_at"] else {})} for r in refs]})
        return result

    # ---------- resumable uploads ----------
    # POST uploads {sha256,size,mime} -> {id, offset, size, chunk} or {complete: true, sha256, size, mime}
    # PUT uploads/<id>?offset=N (one chunk) -> {id, offset, size}; a wrong offset -> 409 {offset}
    # GET uploads/<id> -> progress; POST uploads/<id>/complete -> stored file; DELETE uploads/<id>

    def upload_limits(self, db, uid, sha, size):
        """Refuse an upload that could never be stored. Local libraries only limit single files."""
        if not 0 < size <= MAX_FILE:
            raise Problem("size_limit", 413)

    def _stage_dir(self, uid):
        return self.files_root / uid / ".uploads"

    def _stage_append(self, uid, upload_id, start, data):
        folder = self._stage_dir(uid)
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        path = folder / (upload_id + ".part")
        with open(path, "ab") as out:
            if out.tell() != start:  # A crash left a different length: trust neither, start over.
                out.truncate(0)
                return False
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        return True

    def _stage_open(self, uid, upload_id):
        return (self._stage_dir(uid) / (upload_id + ".part")).open("rb")

    def _stage_drop(self, uid, upload_id):
        (self._stage_dir(uid) / (upload_id + ".part")).unlink(missing_ok=True)

    @staticmethod
    def _session(row):
        return {"id": row["id"], "offset": row["received"], "size": row["size"], "sha256": row["sha256"],
                "mime": row["mime"], "chunk": CHUNK_LIMIT, "complete": False}

    def upload_expire(self, uid, ttl=UPLOAD_TTL):
        with self.db.connect(write=True) as db:
            old = [r["id"] for r in db.execute("SELECT id FROM research_uploads WHERE user_id=? AND updated_at<?",
                                                (uid, now() - ttl))]
            db.executemany("DELETE FROM research_uploads WHERE user_id=? AND id=?", [(uid, x) for x in old])
        for upload_id in old:
            self._stage_drop(uid, upload_id)
        return old

    def upload_begin(self, uid, data):
        sha, size, mime = data.get("sha256"), data.get("size"), data.get("mime") or "application/octet-stream"
        if not isinstance(sha, str) or not SHA.fullmatch(sha) or type(size) is not int or not isinstance(mime, str):
            raise Problem("invalid_upload", 422)
        if not MIME.fullmatch(mime):
            mime = "application/octet-stream"
        self.upload_expire(uid)
        with self.db.connect(write=True) as db:
            known = db.execute("SELECT size, mime FROM research_files WHERE user_id=? AND sha256=?", (uid, sha)).fetchone()
            if known and known["size"] == size and self._object_ok(uid, sha):
                # The account already holds these bytes: nothing needs to be sent.
                db.execute("UPDATE research_files SET created_at=? WHERE user_id=? AND sha256=?", (now(), uid, sha))
                return {"complete": True, "sha256": sha, "size": size, "mime": known["mime"]}
            row = db.execute("SELECT * FROM research_uploads WHERE user_id=? AND sha256=? AND size=? AND mime=?",
                             (uid, sha, size, mime)).fetchone()
            if row:  # Resume the unfinished upload of the same file.
                return self._session(row)
            self.upload_limits(db, uid, sha, size)
            upload_id = secrets.token_urlsafe(18)
            db.execute("INSERT INTO research_uploads VALUES(?,?,?,?,?,0,?,?)", (uid, upload_id, sha, size, mime, now(), now()))
            return self._session(db.execute("SELECT * FROM research_uploads WHERE user_id=? AND id=?",
                                            (uid, upload_id)).fetchone())

    def _object_ok(self, uid, sha):
        return self.objects.exists(uid, sha)

    def _upload_row(self, db, uid, upload_id):
        row = db.execute("SELECT * FROM research_uploads WHERE user_id=? AND id=?",
                         (uid, upload_id if isinstance(upload_id, str) and UPLOAD_ID.fullmatch(upload_id) else "")).fetchone()
        if not row or row["updated_at"] < now() - UPLOAD_TTL:
            raise Problem("upload_not_found", 404)
        return row

    def upload_status(self, uid, upload_id):
        with self.db.connect() as db:
            return self._session(self._upload_row(db, uid, upload_id))

    def upload_append(self, uid, upload_id, offset, stream, length):
        if not 0 < length <= CHUNK_LIMIT:
            raise Problem("size_limit", 413)
        # Read the chunk first, so an early refusal never leaves request bytes on the connection.
        data = stream.read(length)
        if len(data) != length:
            raise Problem("incomplete", 400)
        with self.db.connect(write=True) as db:
            row = self._upload_row(db, uid, upload_id)
            if offset != row["received"]:
                raise UploadOffset(row["received"])
            if offset + length > row["size"]:
                raise Problem("size_limit", 413)
            intact = self._stage_append(uid, upload_id, offset, data)
            if not intact:
                db.execute("DELETE FROM research_upload_parts WHERE user_id=? AND upload_id=?", (uid, upload_id))
                db.execute("UPDATE research_uploads SET received=0 WHERE user_id=? AND id=?", (uid, upload_id))
        if not intact:
            raise UploadOffset(0)
        with self.db.connect(write=True) as db:
            db.execute("INSERT INTO research_upload_parts VALUES(?,?,?,?)", (uid, upload_id, offset, length))
            db.execute("UPDATE research_uploads SET received=?, updated_at=? WHERE user_id=? AND id=?",
                       (offset + length, now(), uid, upload_id))
            return {"id": upload_id, "offset": offset + length, "size": row["size"]}

    def upload_complete(self, uid, upload_id):
        """Check the received bytes against the declared size and SHA-256, then store them like any upload."""
        with self.db.connect() as db:
            row = self._upload_row(db, uid, upload_id)
        if row["received"] != row["size"]:
            raise UploadOffset(row["received"])
        digest = hashlib.sha256()
        try:
            with self._stage_open(uid, upload_id) as staged:
                for chunk in iter(lambda: staged.read(1 << 20), b""):
                    digest.update(chunk)
                if staged.tell() != row["size"] or digest.hexdigest() != row["sha256"]:
                    raise Problem("checksum_mismatch", 422)
                staged.seek(0)
                stored = self.store(uid, staged, row["size"], row["mime"])
        except Problem as problem:
            # Bytes that do not match what was declared, or are not what they claim to be, are
            # discarded. A full account keeps the upload so it can be completed after cleaning up.
            if problem.code != "quota":
                self.upload_cancel(uid, upload_id)
            raise
        self.upload_cancel(uid, upload_id)
        return stored

    def upload_cancel(self, uid, upload_id):
        if not isinstance(upload_id, str) or not UPLOAD_ID.fullmatch(upload_id):
            raise Problem("upload_not_found", 404)
        with self.db.connect(write=True) as db:
            db.execute("DELETE FROM research_uploads WHERE user_id=? AND id=?", (uid, upload_id))
        self._stage_drop(uid, upload_id)
        return {"id": upload_id}

    def unused_files(self, db, uid, candidates=None, grace=None):
        """(old, recent): unreferenced files older than the grace period, and newer ones that are kept."""
        limit = now() - (FILE_GRACE if grace is None else grace)
        rows = db.execute("SELECT sha256, created_at FROM research_files f WHERE user_id=?"
                          " AND NOT EXISTS (SELECT 1 FROM research_items WHERE user_id=f.user_id AND instr(body, f.sha256)>0)"
                          " AND NOT EXISTS (SELECT 1 FROM research_revisions WHERE user_id=f.user_id AND instr(body, f.sha256)>0)",
                          (uid,)).fetchall()
        rows = [r for r in rows if candidates is None or r["sha256"] in candidates]
        return [r["sha256"] for r in rows if r["created_at"] <= limit], [r["sha256"] for r in rows if r["created_at"] > limit]

    def collect(self, uid, candidates=None):
        return self.collect_report(uid, candidates)["removed"]

    def collect_report(self, uid, candidates=None):
        """Remove files that no attachment, note, doc or notebook in this account references, except
        files uploaded within FILE_GRACE (another window may be about to use them). With
        `candidates`, only those files are considered. Returns removed hashes and the number kept."""
        with self.db.connect(write=True) as db:
            files, recent = self.unused_files(db, uid, candidates)
            removed = []
            for sha in files:
                used = db.execute("SELECT 1 FROM research_items WHERE user_id=? AND instr(body, ?) > 0 UNION ALL "
                                  "SELECT 1 FROM research_revisions WHERE user_id=? AND instr(body, ?) > 0 LIMIT 1",
                                  (uid, sha, uid, sha)).fetchone()
                if not used:
                    db.execute("DELETE FROM research_files WHERE user_id=? AND sha256=?", (uid, sha))
                    removed.append(sha)
        for sha in removed:
            self.objects.delete(uid, sha)
        self.upload_expire(uid)
        return {"removed": removed, "kept": len(recent)}

    # ---------- backup and restore ----------

    # Largest backup file, in bytes (manifest and files together). Larger backups are split into
    # volumes. Local Omni uses the cloud's size so a local backup can be restored in the cloud.
    VOLUME_BYTES = BACKUP_VOLUME_BYTES
    MANIFEST_LIMIT = None  # The cloud also bounds the item manifest.

    def _selection(self, uid, root_id):
        """Items, reading positions and the files they use for a backup of one paper or the library."""
        with self.db.connect() as db:
            if root_id:
                if not db.execute("SELECT 1 FROM research_items WHERE user_id=? AND id=?", (uid, root_id)).fetchone():
                    raise Problem("not_found", 404)
                ids = set(self._subtree(db, uid, root_id))
                # Bring the projects this paper is filed under, and items it links to directly.
                for row in db.execute("SELECT dst FROM research_links WHERE user_id=? AND src IN (%s)"
                                      % ",".join("?" * len(ids)), (uid, *ids)):
                    ids.add(row["dst"])
                for row in db.execute("SELECT src FROM research_links WHERE user_id=? AND dst=?", (uid, root_id)):
                    ids.update(self._subtree(db, uid, row["src"]))
                marks = ",".join("?" * len(ids))
                rows = db.execute(f"SELECT * FROM research_items WHERE user_id=? AND id IN ({marks})", (uid, *ids))
            else:
                rows = db.execute("SELECT * FROM research_items WHERE user_id=? AND deleted_at IS NULL", (uid,))
            items = [self._row(r) for r in rows]
            ids = {i["id"] for i in items}
            # Parents outside the selection are dropped so the archive stands on its own.
            for item in items:
                if item["parent"] not in ids:
                    item["parent"] = None
            positions = {r["target"]: json.loads(r["body"]) for r in db.execute(
                "SELECT * FROM research_positions WHERE user_id=?", (uid,)) if r["target"] in ids}
            stored = {r["sha256"]: (r["mime"], r["size"]) for r in db.execute(
                "SELECT sha256, mime, size FROM research_files WHERE user_id=?", (uid,))}
        used = set()
        for item in items:
            used.update(SHA_IN_TEXT.findall(json.dumps(item["body"], ensure_ascii=False)))
        files = {sha: stored[sha] for sha in sorted(used) if sha in stored}
        return items, positions, files

    def _file_bytes(self, uid, sha):
        path = self.file_path(uid, sha)
        return path.read_bytes() if path.is_file() else None

    def _backup(self, uid, root_id):
        items, positions, files = self._selection(uid, root_id)
        manifest = {"format": EXPORT_FORMAT, "version": 1, "schema": SCHEMA_VERSION, "root": root_id,
                    "items": items, "positions": positions, "files": {sha: files[sha][0] for sha in files}}
        raw = json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode()
        if self.MANIFEST_LIMIT and len(raw) > self.MANIFEST_LIMIT:
            raise Problem("size_limit", 413)
        # The same library always gives the same set; any change to an item, position or file changes it,
        # so volumes downloaded one by one are known to belong together.
        backup_set = hashlib.sha256(raw + json.dumps(sorted((s, f[1]) for s, f in files.items())).encode()).hexdigest()[:32]
        volumes = backup_volumes(len(raw), {sha: files[sha][1] for sha in files}, self.VOLUME_BYTES)
        return manifest, raw, files, backup_set, volumes

    def export_plan(self, uid, root_id=None):
        """How many backup files a backup of this selection takes, and the set they belong to."""
        _, raw, files, backup_set, volumes = self._backup(uid, root_id)
        return {"volumes": len(volumes), "set": backup_set,
                "bytes": len(raw) + sum(size for _, size in files.values()),
                "volume_bytes": self.VOLUME_BYTES}

    def export(self, uid, root_id=None, volume=None, backup_set=None):
        """Zip the selected paper (with everything under it) or the whole library, files included.
        Without `volume` the backup must fit one file (the format every Omni version reads).
        With `volume` (1-based) and the `backup_set` from export_plan, one volume of a larger backup:
        volume 1 holds every item and lists every file; each volume carries its share of the files."""
        manifest, raw, files, current, volumes = self._backup(uid, root_id)
        if volume is None:
            if len(volumes) > 1:
                raise Detailed("size_limit", 413, volumes=len(volumes), set=current)
            chosen, manifest["exported"] = volumes[0], now()
        else:
            if backup_set != current:
                raise Detailed("export_changed", 409, set=current, volumes=len(volumes))
            if not 1 <= volume <= len(volumes):
                raise Problem("not_found", 404)
            chosen = volumes[volume - 1]
            listed = manifest["files"]
            manifest = {**manifest, "version": 2, "exported": now(), "set": current,
                        "volume": volume, "volumes": len(volumes),
                        "files": {sha: files[sha][0] for sha in chosen}}
            if volume == 1:
                manifest["library_files"] = listed
            else:
                manifest.update(items=[], positions={})
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, separators=(",", ":")),
                             compress_type=zipfile.ZIP_DEFLATED)
            del raw
            for sha in chosen:
                data = self._file_bytes(uid, sha)
                if data is not None:
                    archive.writestr("files/" + sha, data)
        return buffer.getvalue()

    def restore(self, uid, blob, overwrite=False):
        """Restore an export. Existing items are kept unless overwrite is set. IDs and links are preserved."""
        try:
            archive = zipfile.ZipFile(io.BytesIO(blob))
            manifest = json.loads(archive.read("manifest.json").decode("utf-8"))
        except (zipfile.BadZipFile, KeyError, ValueError):
            raise Problem("invalid_backup", 422) from None
        if manifest.get("format") != EXPORT_FORMAT or not isinstance(manifest.get("items"), list):
            raise Problem("invalid_backup", 422)
        files = manifest.get("files", {})
        for sha, mime in files.items():
            if not SHA.fullmatch(sha):
                raise Problem("invalid_backup", 422)
            info = archive.getinfo("files/" + sha) if "files/" + sha in archive.namelist() else None
            if info is None or info.file_size > MAX_FILE:
                raise Problem("invalid_backup", 422)
            with archive.open(info) as source:
                stored = self.store(uid, source, info.file_size, mime)
            if stored["sha256"] != sha:
                raise Problem("corrupt_file", 422)
        if manifest.get("version") == 2:
            # One volume of a larger backup. Volumes with only files are stored first (they are
            # kept like fresh uploads until the volume with the items refers to them); the volume
            # with the items is restored once every file it lists is here.
            volume, volumes = manifest.get("volume"), manifest.get("volumes")
            if type(volume) is not int or type(volumes) is not int or not 1 <= volume <= volumes:
                raise Problem("invalid_backup", 422)
            if volume > 1:
                return {"created": 0, "kept": 0, "replaced": 0, "files": len(files),
                        "volume": volume, "volumes": volumes, "set": manifest.get("set")}
            listed = manifest.get("library_files") or {}
            with self.db.connect() as db:
                present = {r["sha256"] for r in db.execute("SELECT sha256 FROM research_files WHERE user_id=?", (uid,))}
            missing = [sha for sha in listed if sha not in present]
            if missing:
                raise Detailed("missing_volume", 422, missing=len(missing), volumes=volumes, set=manifest.get("set"))
            files = listed
        items = sorted(manifest["items"], key=lambda i: self._depth(manifest["items"], i))
        created, kept, replaced = 0, 0, 0
        for item in items:
            if not isinstance(item, dict):
                raise Problem("invalid_backup", 422)
            with self.db.connect() as db:
                row = db.execute("SELECT version, kind FROM research_items WHERE user_id=? AND id=?",
                                 (uid, item.get("id"))).fetchone()
            data = {"kind": item.get("kind"), "title": item.get("title", ""), "body": item.get("body"),
                    "parent": item.get("parent")}
            if data["parent"] is not None:
                with self.db.connect() as db:
                    if not db.execute("SELECT 1 FROM research_items WHERE user_id=? AND id=?",
                                      (uid, data["parent"])).fetchone():
                        data["parent"] = None
            if row and not overwrite:
                kept += 1
                continue
            if row and row["kind"] != data["kind"]:
                kept += 1
                continue
            self.save(uid, item.get("id"), {**data, "version": row["version"] if row else 0})
            if row:
                replaced += 1
                with self.db.connect(write=True) as db:
                    db.execute("UPDATE research_items SET deleted_at=NULL WHERE user_id=? AND id=?", (uid, item["id"]))
            else:
                created += 1
        for target, value in (manifest.get("positions") or {}).items():
            try:
                self.position(uid, target, value)
            except Problem:
                pass
        return {"created": created, "kept": kept, "replaced": replaced, "files": len(files)}

    @staticmethod
    def _depth(items, item):
        parents = {i.get("id"): i.get("parent") for i in items if isinstance(i, dict)}
        depth, cursor, seen = 0, item.get("parent") if isinstance(item, dict) else None, set()
        while cursor in parents and cursor not in seen:
            seen.add(cursor)
            depth += 1
            cursor = parents[cursor]
        return depth

    # ---------- Goodnotes archives ----------

    def inspect_goodnotes(self, uid, sha):
        """List what a .goodnotes package holds and extract embedded PDFs and images as new files.

        A .goodnotes file is a ZIP container. Its page and stroke records use an
        undocumented binary format, so strokes are reported but never rewritten.
        """
        path, _, _ = self.open_file(uid, sha)
        try:
            archive = zipfile.ZipFile(path)
        except zipfile.BadZipFile:
            raise Problem("not_goodnotes", 422) from None
        entries, extracted = [], []
        with archive:
            for info in archive.infolist()[:5000]:
                name = info.filename
                lower = name.lower()
                kind = ("pdf" if lower.endswith(".pdf") else "image" if lower.endswith((".png", ".jpg", ".jpeg"))
                        else "notes" if "notes" in lower else "other")
                entries.append({"name": name[:300], "size": info.file_size, "type": kind})
                if kind in ("pdf", "image") and 0 < info.file_size <= MAX_FILE and len(extracted) < 50:
                    mime = "application/pdf" if kind == "pdf" else "image/png" if lower.endswith(".png") else "image/jpeg"
                    with archive.open(info) as source:
                        try:
                            stored = self.store(uid, source, info.file_size, mime)
                        except Problem:
                            continue
                    extracted.append({**stored, "name": os.path.basename(name)[:200]})
        return {"entries": entries, "extracted": extracted,
                "strokes_editable": False}

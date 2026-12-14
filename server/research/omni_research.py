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
MAX_FILE = 512 * 1024 * 1024
# Resumable uploads: each PUT carries at most one chunk; unfinished uploads expire after a day.
CHUNK_LIMIT = 4 * 1024 * 1024
UPLOAD_TTL = 24 * 3600
UPLOAD_ID = re.compile(r"[A-Za-z0-9_-]{16,64}")
ITEM_ID = re.compile(r"[A-Za-z0-9_-]{8,64}")
SHA = re.compile(r"[0-9a-f]{64}")
MIME = re.compile(r"[a-z0-9.+-]{1,40}/[a-z0-9.+-]{1,80}")
EXPORT_FORMAT = "omni-research"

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



def rebuild_search_index(db):
    """Re-extract the search text of every item of every account. Safe to run any number of times."""
    rows = db.execute("SELECT user_id, id, kind, title, body FROM research_items").fetchall()
    db.execute("DELETE FROM research_fts")
    for row in rows:
        try:
            body = json.loads(row["body"])
        except ValueError:
            body = {}
        db.execute("INSERT INTO research_fts(user_id,id,kind,title,content) VALUES(?,?,?,?,?)",
                   (row["user_id"], row["id"], row["kind"], row["title"],
                    text_of(row["kind"], row["title"], body if isinstance(body, dict) else {})))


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
            for version in sorted(MIGRATIONS):
                if version > current:
                    step = MIGRATIONS[version]
                    if callable(step):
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
                "links": [[r["src"], r["dst"]] for r in links], "schema": SCHEMA_VERSION}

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
            if current and KINDS[kind][1] and current["body"] != raw:
                db.execute("INSERT OR REPLACE INTO research_revisions VALUES(?,?,?,?,?,?)",
                           (uid, item_id, version, current["title"], current["body"], current["updated_at"]))
                db.execute("""DELETE FROM research_revisions WHERE user_id=? AND item_id=? AND version NOT IN
                              (SELECT version FROM research_revisions WHERE user_id=? AND item_id=?
                               ORDER BY version DESC LIMIT ?)""", (uid, item_id, uid, item_id, HISTORY_LIMIT))
            db.execute("""INSERT INTO research_items(user_id,id,kind,parent_id,title,body,version,created_at,updated_at)
                          VALUES(?,?,?,?,?,?,?,?,?)
                          ON CONFLICT(user_id,id) DO UPDATE SET parent_id=excluded.parent_id, title=excluded.title,
                          body=excluded.body, version=excluded.version, updated_at=excluded.updated_at,
                          deleted_at=NULL""",
                       (uid, item_id, kind, parent, title, raw, version + 1, stamp, stamp))
            self._index(db, uid, item_id, kind, title, json.loads(raw), links)
        return {"id": item_id, "version": version + 1, "updated": stamp}

    @staticmethod
    def _index(db, uid, item_id, kind, title, body, links):
        db.execute("DELETE FROM research_fts WHERE user_id=? AND id=?", (uid, item_id))
        db.execute("INSERT INTO research_fts(user_id,id,kind,title,content) VALUES(?,?,?,?,?)",
                   (uid, item_id, kind, title, text_of(kind, title, body)))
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
            db.execute(f"DELETE FROM research_fts WHERE user_id=? AND id IN ({marks})", (uid, *ids))
            db.execute(f"DELETE FROM research_positions WHERE user_id=? AND target IN ({marks})", (uid, *ids))
            db.execute(f"DELETE FROM research_items WHERE user_id=? AND id IN ({marks})", (uid, *ids))
        self.collect(uid)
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
                db.execute("INSERT OR IGNORE INTO research_files VALUES(?,?,?,?,?)", (uid, sha, size, mime, now()))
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

    def collect(self, uid):
        """Remove files that no attachment, note, doc or notebook in this account references."""
        with self.db.connect(write=True) as db:
            files = [r["sha256"] for r in db.execute("SELECT sha256 FROM research_files WHERE user_id=?", (uid,))]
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
        return removed

    # ---------- backup and restore ----------

    def export(self, uid, root_id=None):
        """Zip the selected paper (with everything under it) or the whole library, files included."""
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
            files = {r["sha256"]: r["mime"] for r in db.execute(
                "SELECT sha256, mime FROM research_files WHERE user_id=?", (uid,))}
        used = {sha for sha in files if any(sha in json.dumps(i["body"]) for i in items)}
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
            manifest = {"format": EXPORT_FORMAT, "version": 1, "schema": SCHEMA_VERSION, "exported": now(),
                        "root": root_id, "items": items, "positions": positions,
                        "files": {sha: files[sha] for sha in sorted(used)}}
            archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=1))
            for sha in sorted(used):
                path = self.file_path(uid, sha)
                if path.is_file():
                    archive.write(path, "files/" + sha)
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

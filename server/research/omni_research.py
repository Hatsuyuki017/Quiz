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

SCHEMA_VERSION = 1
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

# Ordered migrations. Each runs once inside a transaction and bumps research_meta.schema.
MIGRATIONS = {
    1: SCHEMA,
}


def now():
    return int(time.time())


def new_id():
    return secrets.token_urlsafe(12)


def text_of(kind, title, body):
    """Plain text for the search index. Never executed or rendered."""
    parts = [title]
    if kind == "paper":
        for key in ("authors", "abstract", "doi", "arxiv", "venue", "year", "tags", "keywords", "fulltext"):
            value = body.get(key)
            if isinstance(value, list):
                parts.extend(str(v) for v in value)
            elif value is not None:
                parts.append(str(value))
    elif kind in ("note", "doc", "template"):
        parts.append(str(body.get("text", "")))
    elif kind == "notebook":
        for cell in body.get("cells", []) if isinstance(body.get("cells"), list) else []:
            if isinstance(cell, dict):
                source = cell.get("source", "")
                parts.append("".join(source) if isinstance(source, list) else str(source))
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
        with database.connect(write=True) as db:
            db.execute("CREATE TABLE IF NOT EXISTS research_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            row = db.execute("SELECT value FROM research_meta WHERE key='schema'").fetchone()
            current = int(row["value"]) if row else 0
            for version in sorted(MIGRATIONS):
                if version > current:
                    for statement in MIGRATIONS[version].split(";\n"):
                        if statement.strip():
                            db.execute(statement)
                    db.execute("INSERT OR REPLACE INTO research_meta VALUES('schema', ?)", (str(version),))
            if current > SCHEMA_VERSION:
                raise RuntimeError("Omni research schema is newer than this program")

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

    def search(self, uid, query, kinds=None):
        query = (query or "").strip()[:200]
        if not query:
            return []
        with self.db.connect() as db:
            if len(query) >= 3:
                phrase = '"' + query.replace('"', '""') + '"'
                rows = db.execute("""SELECT f.id, f.kind, f.title,
                           snippet(research_fts, 4, '[', ']', '…', 16) AS snip
                           FROM research_fts f JOIN research_items i ON i.user_id=f.user_id AND i.id=f.id
                           WHERE research_fts MATCH ? AND f.user_id=? AND i.deleted_at IS NULL
                           ORDER BY rank LIMIT 100""", ("{title content}: " + phrase, uid)).fetchall()
            else:
                like = "%" + query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
                rows = db.execute("""SELECT f.id, f.kind, f.title, substr(f.content, 1, 120) AS snip
                           FROM research_fts f JOIN research_items i ON i.user_id=f.user_id AND i.id=f.id
                           WHERE f.user_id=? AND i.deleted_at IS NULL AND
                           (f.title LIKE ? ESCAPE '\\' OR f.content LIKE ? ESCAPE '\\') LIMIT 100""",
                                  (uid, like, like)).fetchall()
        return [{"id": r["id"], "kind": r["kind"], "title": r["title"], "snippet": r["snip"]}
                for r in rows if not kinds or r["kind"] in kinds]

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
        return self.files_root / uid / sha[:2] / sha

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
            target = self.file_path(uid, sha)
            target.parent.mkdir(mode=0o700, exist_ok=True)
            if not target.exists():
                os.replace(tmp.name, target)
                target.chmod(0o600)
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
        path = self.file_path(uid, sha)
        if not row or not path.is_file():
            raise Problem("not_found", 404)
        return path, row["size"], row["mime"]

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
            self.file_path(uid, sha).unlink(missing_ok=True)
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

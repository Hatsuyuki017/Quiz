"""One production research request per process. Node supplies the authenticated uid and user key.

Only authenticated ciphertext is persisted. The encrypted database snapshot is the commit point.
Back up the entire production-v1 directory under a shared lock on .lock, plus the application
key held separately. User-requested portable ZIP exports intentionally contain readable data.
"""
from contextlib import closing, contextmanager
import fcntl
from hashlib import sha256
from http.client import HTTPException, HTTPSConnection
import io
import hmac
import secrets
import tempfile
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import sys
from urllib.parse import parse_qsl, quote
import zipfile
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE if (HERE / 'omni_research.py').is_file() else HERE.parents[1]))
import omni_metadata
from omni_db import Problem
from omni_research import CHUNK_LIMIT, EXPORT_FORMAT, ITEM_ID, MIME, SCHEMA_VERSION, SHA, Research, now

MIB = 1 << 20
# One attachment is decrypted and served by a single process, so it must fit the 52 MiB response
# cap and the 256 MiB address-space limit below. Larger values are lowered to this ceiling.
FILE_CEILING = 48 * MIB


def configured(env):
    """Storage limits from the environment. Unset, empty or invalid values keep the defaults,
    which are the long-standing production limits; out-of-range values are clamped."""
    def read(name, default, low, high, unit=MIB):
        raw = (env.get(name) or '').strip()
        if not raw.isdigit() or int(raw) == 0:
            return default
        return max(low, min(high, int(raw) * unit))
    return {
        'file': read('OMNI_RESEARCH_FILE_MIB', 16 * MIB, MIB, FILE_CEILING),
        'account': read('OMNI_RESEARCH_ACCOUNT_MIB', 32 * MIB, MIB, 1 << 40),
        'files': read('OMNI_RESEARCH_ACCOUNT_FILES', 512, 1, 100000, unit=1),
        'site': read('OMNI_RESEARCH_SITE_MIB', 256 * MIB, MIB, 1 << 44),
        'reserve': read('OMNI_RESEARCH_RESERVE_MIB', 128 * MIB, 16 * MIB, 1 << 40),
    }


LIMITS = configured(os.environ)
BODY_LIMIT, BACKUP_LIMIT = 16 * MIB, 52 * MIB  # Bytes per request (one upload chunk is at most 4 MiB)
FILE_LIMIT = LIMITS['file']
DB_LIMIT, FILES_LIMIT, SITE_LIMIT = 16 * MIB, LIMITS['account'], LIMITS['site']
MAX_ITEMS, MAX_FILES = 2048, LIMITS['files']
RESERVE = LIMITS['reserve']
MAGIC = b'OMR1'
OVERHEAD = len(MAGIC) + 12 + 16  # Format prefix, random GCM nonce, authentication tag
PREFIX = '/api/research/'
PURGE = ('PURGE', '/__internal/research')
ARXIV = r'[0-9]{2}(?:0[1-9]|1[0-2])\.[0-9]{4,5}(?:v[1-9][0-9]{0,2})?'
JSON_TYPE = 'application/json; charset=utf-8'
INLINE = {'application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp',
          'text/plain', 'text/csv', 'application/json'}


def answer(value, status=200):
    return status, {'content-type': JSON_TYPE}, json.dumps(
        value, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode()


def public_bytes(host, target, accept, limit, failure):
    """Only called with a fixed HTTPS host and a path made from a validated identifier."""
    try:
        with closing(HTTPSConnection(host, timeout=8)) as client:
            client.request('GET', target, headers={'Accept': accept, 'User-Agent': omni_metadata.AGENT})
            with client.getresponse() as response:
                if response.status == 404 and failure == 'metadata_unavailable':
                    raise Problem('metadata_not_found', 404)
                if response.status != 200:  # Including redirects. No cookies, proxy or follow-up requests.
                    raise Problem(failure, 502)
                if int(response.getheader('Content-Length') or 0) > limit:
                    raise Problem('size_limit', 413)
                data = response.read(limit + 1)
                if len(data) > limit:
                    raise Problem('size_limit', 413)
                return data
    except (OSError, HTTPException, ValueError):
        raise Problem(failure, 502) from None


def metadata(value):
    value = value.strip().lower() if isinstance(value, str) else ''
    match = re.fullmatch(r'(?:arxiv:|10\.48550/arxiv\.|https://arxiv\.org/(?:abs|pdf)/)?(' +
                         ARXIV + r')(?:\.pdf)?', value.removeprefix('https://doi.org/'))
    if match:
        identifier = match[1]
        parser = omni_metadata.arxiv
        host, path, accept = 'export.arxiv.org', '/api/query?id_list=' + identifier, 'application/atom+xml'
    else:
        doi = re.fullmatch(r'(?:doi:\s*|https://doi\.org/)?(10\.[0-9]{4,9}/[a-z0-9._;()/:+-]{1,220})', value)
        if not doi or any(part in ('', '.', '..') for part in doi[1].split('/')):
            raise Problem('invalid_identifier', 422)
        identifier = doi[1]
        parser = omni_metadata.crossref
        host, path, accept = 'api.crossref.org', '/works/' + quote(identifier, safe='/'), 'application/json'

    def fetch(_request, timeout):
        return io.BytesIO(public_bytes(host, path, accept, 2 * MIB, 'metadata_unavailable'))

    try:
        return parser(identifier, fetch)
    except Problem:
        raise
    except Exception:
        raise Problem('metadata_unavailable', 502) from None


def usage(path):
    if path.is_symlink():
        raise Problem('storage', 500)
    total = 0
    for child in path.iterdir():
        if child.is_symlink():
            raise Problem('storage', 500)
        total += usage(child) if child.is_dir() else max(child.stat().st_size, 4096)
    return total


def sync_dir(directory):
    handle = os.open(directory, os.O_DIRECTORY | os.O_RDONLY)
    try:
        os.fsync(handle)
    finally:
        os.close(handle)


class Vault:
    """A single account's authenticated index and immutable attachment objects."""
    def __init__(self, root, uid, key):
        self.root = root
        self.index = root / 'library.enc'
        self.context = b'omni/production/research/v1\0' + uid.encode() + b'\0'
        self.aead = AESGCM(key)
        self.name_key = hmac.digest(key, self.context + b'filenames', 'sha256')
        self.pending = []
        self.published = False

    def blob(self, sha):
        name = hmac.digest(self.name_key, sha.encode('ascii'), 'sha256').hex()
        return self.root / 'research' / (name + '.enc')

    @staticmethod
    def part_purpose(upload_id, start):
        return b'upload:' + upload_id.encode('ascii') + b':' + str(start).encode('ascii')

    def part(self, upload_id, start):
        # Chunks of unfinished uploads: encrypted like attachments, names keyed the same way.
        name = hmac.digest(self.name_key, self.part_purpose(upload_id, start), 'sha256').hex()
        return self.root / 'uploads' / (name + '.enc')

    def read(self, path, purpose, limit):
        if path.is_symlink() or path.stat().st_size > limit + OVERHEAD:
            raise Problem('storage', 500)
        with path.open('rb') as stream:
            if stream.read(len(MAGIC)) != MAGIC:
                raise Problem('storage', 500)
            nonce = stream.read(12)
            try:
                return self.aead.decrypt(nonce, stream.read(), self.context + purpose)
            except (InvalidTag, ValueError):
                raise Problem('storage', 500) from None

    def write(self, path, purpose, data, repair=False):
        if shutil.disk_usage(self.root).free < RESERVE + len(data) + OVERHEAD + 4096:
            raise Problem('quota', 507)
        nonce = secrets.token_bytes(12)
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.stage-', delete=False) as output:
            tmp = Path(output.name)
            try:
                output.write(MAGIC + nonce)
                output.write(self.aead.encrypt(nonce, data, self.context + purpose))
                output.flush()
                os.fsync(output.fileno())
                output.close()
                os.replace(tmp, path)
                if path == self.index:
                    self.published = True
                elif not repair:
                    self.pending.append(path)
                sync_dir(path.parent)
            finally:
                tmp.unlink(missing_ok=True)

    def prune(self, references, parts=()):
        # Remove only unreachable attachments and upload chunks of an authenticated, committed index.
        keep = {self.blob(sha) for sha in references}
        for path in (self.root / 'research').glob('*.enc'):
            if path not in keep:
                path.unlink()
        keep = {self.part(upload_id, start) for upload_id, start in parts}
        for path in (self.root / 'uploads').glob('*.enc'):
            if path not in keep:
                path.unlink()


class VaultObjects:
    """The encrypted account volume behind the same object interface as omni_research.LocalObjects.

    Keys are SHA-256 digests. Objects are AES-256-GCM encrypted under the account key with the
    digest in the associated data, and stored under an HMAC of the digest. Deleting is deferred to
    Vault.prune, which runs only after the new index has been committed.
    """
    def __init__(self, vault):
        self.vault = vault

    def put(self, uid, key, source):
        data = source if isinstance(source, (bytes, bytearray)) else Path(source).read_bytes()
        self.vault.write(self.vault.blob(key), b'file:' + key.encode(), bytes(data))

    def get(self, uid, key):
        return io.BytesIO(self.vault.read(self.vault.blob(key), b'file:' + key.encode(), FILE_LIMIT))

    def delete(self, uid, key):
        pass  # Unreferenced objects are removed by Vault.prune after the next commit.

    def exists(self, uid, key):
        return self.vault.blob(key).is_file()

    def size(self, uid, key):
        return self.vault.blob(key).stat().st_size - OVERHEAD


class AccountDB:
    """One private in-memory transaction, including all steps of a ZIP restore."""
    def __init__(self, vault, conn, uid):
        self.vault, self.root, self.conn = vault, vault.root, conn
        if vault.index.exists():
            conn.deserialize(vault.read(vault.index, b'index', DB_LIMIT))
        conn.execute('PRAGMA temp_store=MEMORY')
        conn.execute('PRAGMA journal_mode=MEMORY')
        conn.execute('PRAGMA foreign_keys=ON')
        page = conn.execute('PRAGMA page_size').fetchone()[0]
        conn.execute('PRAGMA max_page_count=' + str(DB_LIMIT // page))
        conn.row_factory = sqlite3.Row
        conn.execute('BEGIN IMMEDIATE')
        conn.execute('CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY)')
        conn.execute('INSERT OR IGNORE INTO accounts VALUES (?)', (uid,))

    @contextmanager
    def connect(self, write=False):
        yield self.conn

    def commit_snapshot(self, budget):
        files = self.conn.execute('SELECT sha256, size FROM research_files').fetchall()
        parts = self.conn.execute('SELECT upload_id, start, length FROM research_upload_parts').fetchall()
        image = self.conn.serialize()
        allocated = (len(image) + OVERHEAD + sum(max(r['size'] + OVERHEAD, 4096) for r in files)
                     + sum(max(r['length'] + OVERHEAD, 4096) for r in parts))
        if allocated > budget or len(image) > DB_LIMIT:
            raise Problem('quota', 507)
        self.vault.write(self.vault.index, b'index', image)
        self.vault.prune((row['sha256'] for row in files), [(r['upload_id'], r['start']) for r in parts])


class PrivateResearch(Research):
    def __init__(self, database):
        super().__init__(database)
        self.objects = VaultObjects(database.vault)

    def save(self, uid, item_id, data):
        if data.get('version') == 0:
            count = self.db.conn.execute('SELECT count(*) FROM research_items').fetchone()[0]
            if count >= MAX_ITEMS:
                raise Problem('quota', 507)
        return super().save(uid, item_id, data)

    def store(self, uid, stream, size, mime):
        if not 0 < size <= FILE_LIMIT:
            raise Problem('size_limit', 413)
        data = stream.read(size)
        if len(data) != size:
            raise Problem('incomplete', 422)
        if not MIME.fullmatch(mime or ''):
            mime = 'application/octet-stream'
        if mime == 'application/pdf' and not data.startswith(b'%PDF-'):
            raise Problem('not_a_pdf', 422)
        sha = sha256(data).hexdigest()
        db, vault = self.db.conn, self.db.vault
        previous = db.execute('SELECT mime FROM research_files WHERE sha256=?', (sha,)).fetchone()
        if previous:
            mime = previous['mime']
            # Re-importing an authentic backup also repairs an unreadable attachment.
            # The digest is calculated from the supplied bytes, never taken on trust.
            try:
                self.open_file(uid, sha)[0].close()
            except (Problem, FileNotFoundError):
                vault.write(vault.blob(sha), b'file:' + sha.encode(), data, repair=True)  # Not via put: no rollback
        else:
            count, used = db.execute('SELECT count(*), coalesce(sum(max(size,4096)),0) FROM research_files').fetchone()
            if count >= MAX_FILES or used + max(4096, size) > FILES_LIMIT:
                raise Problem('quota', 507)
            self.objects.put(uid, sha, data)
            db.execute('INSERT INTO research_files VALUES (?,?,?,?,?)', (uid, sha, size, mime, now()))
        return {'sha256': sha, 'size': size, 'mime': mime}

    def usage(self, uid):
        # The same accounting as store(): each object occupies at least one 4 KiB block.
        count, used = self.db.conn.execute(
            'SELECT count(*), coalesce(sum(max(size,4096)),0) FROM research_files WHERE user_id=?', (uid,)).fetchone()
        pending = self.db.conn.execute('SELECT coalesce(sum(size),0) FROM research_uploads WHERE user_id=?',
                                       (uid,)).fetchone()[0]
        return {'file_limit': FILE_LIMIT, 'files_used': used, 'files_limit': FILES_LIMIT, 'files': count,
                'files_count_limit': MAX_FILES, 'uploads_pending': pending, 'chunk': CHUNK_LIMIT}

    # Resumable uploads: the protocol is Research's; chunks live in the encrypted volume.
    def upload_limits(self, db, uid, sha, size):
        if not 0 < size <= FILE_LIMIT:
            raise Problem('size_limit', 413)
        # Unfinished uploads count as if they were stored, so parallel uploads cannot overrun the quota.
        count, used = db.execute('SELECT count(*), coalesce(sum(max(size,4096)),0) FROM research_files').fetchone()
        waiting, reserved = db.execute(
            'SELECT count(*), coalesce(sum(max(size,4096)),0) FROM research_uploads').fetchone()
        if count + waiting + 1 > MAX_FILES or used + reserved + max(4096, size) > FILES_LIMIT:
            raise Problem('quota', 507)

    def _object_ok(self, uid, sha):
        return self.objects.exists(uid, sha)

    def _stage_append(self, uid, upload_id, start, data):
        vault = self.db.vault
        vault.part(upload_id, start).parent.mkdir(mode=0o700, exist_ok=True)
        vault.write(vault.part(upload_id, start), vault.part_purpose(upload_id, start), data)
        return True

    def _stage_open(self, uid, upload_id):
        vault, data, expected = self.db.vault, bytearray(), 0
        for row in self.db.conn.execute('SELECT start, length FROM research_upload_parts WHERE user_id=? AND upload_id=?'
                                        ' ORDER BY start', (uid, upload_id)):
            chunk = vault.read(vault.part(upload_id, row['start']), vault.part_purpose(upload_id, row['start']), CHUNK_LIMIT)
            if row['start'] != expected or len(chunk) != row['length']:
                raise Problem('storage', 500)
            data += chunk
            expected += len(chunk)
        return io.BytesIO(bytes(data))

    def _stage_drop(self, uid, upload_id):
        pass  # The chunk rows go with the upload row; Vault.prune removes their files after commit.

    def open_file(self, uid, sha):
        if not SHA.fullmatch(sha):
            raise Problem('not_found', 404)
        row = self.db.conn.execute('SELECT size,mime FROM research_files WHERE user_id=? AND sha256=?',
                                   (uid, sha)).fetchone()
        if not row:
            raise Problem('not_found', 404)
        vault = self.db.vault
        data = self.objects.get(uid, sha).getvalue()
        if len(data) != row['size'] or sha256(data).hexdigest() != sha:
            raise Problem('storage', 500)
        return io.BytesIO(data), row['size'], row['mime']

    def collect(self, uid):
        # Unlink only after the new index has been fsynced and atomically installed.
        db = self.db.conn
        unused = [row[0] for row in db.execute("""
            SELECT sha256 FROM research_files f WHERE user_id=?
            AND NOT EXISTS (SELECT 1 FROM research_items WHERE instr(body, f.sha256)>0)
            AND NOT EXISTS (SELECT 1 FROM research_revisions WHERE instr(body, f.sha256)>0)
        """, (uid,))]
        db.executemany('DELETE FROM research_files WHERE user_id=? AND sha256=?', [(uid, x) for x in unused])
        return unused

    def export(self, uid, root_id=None):
        # Preserve Omni's portable selection semantics without writing decrypted files.
        db = self.db.conn
        if root_id:
            self.get(uid, root_id)
            ids = set(self._subtree(db, uid, root_id))
            marks = ','.join('?' * len(ids))
            ids.update(r[0] for r in db.execute(
                f'SELECT dst FROM research_links WHERE user_id=? AND src IN ({marks})', (uid, *ids)))
            for row in db.execute('SELECT src FROM research_links WHERE user_id=? AND dst=?', (uid, root_id)):
                ids.update(self._subtree(db, uid, row[0]))
            rows = db.execute('SELECT * FROM research_items WHERE user_id=?', (uid,))
            items = [self._row(r) for r in rows if r['id'] in ids]
        else:
            items = [self._row(r) for r in db.execute(
                'SELECT * FROM research_items WHERE user_id=? AND deleted_at IS NULL', (uid,))]
        ids = {item['id'] for item in items}
        used = set()
        for item in items:
            if item['parent'] not in ids:
                item['parent'] = None
            used.update(SHA.findall(json.dumps(item['body'], ensure_ascii=False)))
        positions = {r['target']: json.loads(r['body']) for r in
                     db.execute('SELECT * FROM research_positions WHERE user_id=?', (uid,)) if r['target'] in ids}
        files = {r['sha256']: r['mime'] for r in db.execute('SELECT * FROM research_files WHERE user_id=?', (uid,))
                 if r['sha256'] in used}
        manifest = {'format': EXPORT_FORMAT, 'version': 1, 'schema': SCHEMA_VERSION, 'exported': now(),
                    'root': root_id, 'items': items, 'positions': positions, 'files': files}
        raw = json.dumps(manifest, ensure_ascii=False, separators=(',', ':')).encode()
        if len(raw) > 20 * MIB:
            raise Problem('size_limit', 413)
        del manifest, items, positions
        output = io.BytesIO()
        with zipfile.ZipFile(output, 'w') as archive:
            archive.writestr('manifest.json', raw, compress_type=zipfile.ZIP_DEFLATED)
            del raw
            for sha in files:
                archive.writestr('files/' + sha, self.open_file(uid, sha)[0].getvalue())
        return output.getvalue()


def check_archive(data, backup=False):
    # Reject oversized catalogues before ZipFile allocates an object for each member.
    if data.count(b'PK\x01\x02') > 2048:
        raise Problem('size_limit', 413)
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            entries = archive.infolist()
            if len({e.filename for e in entries}) != len(entries):
                raise Problem('invalid_backup', 422)
            if sum(e.file_size for e in entries) > BACKUP_LIMIT:
                raise Problem('size_limit', 413)
            for e in entries:
                if e.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED) or e.flag_bits & 1:
                    raise Problem('invalid_backup', 422)
                if e.file_size > (20 * MIB if backup and e.filename == 'manifest.json' else FILE_LIMIT):
                    raise Problem('size_limit', 413)
            if backup:
                manifest = json.loads(archive.read('manifest.json').decode())
                files = manifest.get('files', {})
                items = manifest.get('items')
                if (manifest.get('format') != EXPORT_FORMAT or manifest.get('version') != 1
                        or type(manifest.get('schema')) is not int or not 1 <= manifest['schema'] <= SCHEMA_VERSION
                        or not isinstance(items, list)
                        or not isinstance(files, dict) or not isinstance(manifest.get('positions', {}), dict)
                        or any(not SHA.fullmatch(key) or not isinstance(mime, str) or not MIME.fullmatch(mime)
                               for key, mime in files.items())
                        or set(archive.namelist()) != {'manifest.json', *('files/' + key for key in files)}
                        or any(not isinstance(item, dict) or not isinstance(item.get('id'), str)
                               or not ITEM_ID.fullmatch(item['id']) for item in items)
                        or len({item['id'] for item in items}) != len(items)):
                    raise Problem('invalid_backup', 422)
                if (len(items) > MAX_ITEMS or len(manifest.get('positions', {})) > MAX_ITEMS
                        or len(manifest.get('files', {})) > MAX_FILES):
                    raise Problem('size_limit', 413)
    except (zipfile.BadZipFile, KeyError, AttributeError, ValueError, TypeError):
        raise Problem('invalid_backup' if backup else 'not_goodnotes', 422) from None


def file_response(file, requested, name):
    stream, size, mime = file
    start, end = 0, size - 1
    headers = {'accept-ranges': 'bytes', 'content-type': mime if mime in INLINE else 'application/octet-stream',
               'content-security-policy': "default-src 'none'; sandbox; frame-ancestors 'self'"}
    if name or mime not in INLINE:
        safe = re.sub(r'[^\w. ()\[\]-]+', '_', name)[:120] or 'download'
        mode = 'inline' if mime in INLINE else 'attachment'
        headers['content-disposition'] = mode + "; filename*=UTF-8''" + quote(safe)
    if requested:
        match = re.fullmatch(r'bytes=([0-9]{0,18})-([0-9]{0,18})', requested.strip())
        if not match or not any(match.groups()):
            return 416, {'content-range': f'bytes */{size}'}, b''
        if match[1]:
            start = int(match[1])
            if match[2]:
                end = min(end, int(match[2]))
        else:
            start = max(0, size - int(match[2]))
        if start > end:
            return 416, {'content-range': f'bytes */{size}'}, b''
        headers['content-range'] = f'bytes {start}-{end}/{size}'
    stream.seek(start)
    return (206 if requested else 200), headers, stream.read(end - start + 1)


def dispatch(store, uid, method, path, params, headers, body):
    parts = path.split('/')
    mime = headers.get('content-type', '').partition(';')[0].strip().lower()

    def payload(limit=BODY_LIMIT):
        if mime != 'application/json':
            raise Problem('json_required', 415)
        if len(body) > limit:
            raise Problem('size_limit', 413)
        value = json.loads(body.decode('utf-8'))
        if not isinstance(value, dict):
            raise Problem('invalid_data', 422)
        return value

    if path == 'items' and method == 'GET':
        return answer(store.list(uid, trash=params.get('trash') == '1'))
    if parts[0] == 'items' and len(parts) >= 2 and ITEM_ID.fullmatch(parts[1]):
        key = parts[1]
        if len(parts) == 2:
            if method == 'GET':
                return answer(store.get(uid, key))
            if method == 'PUT':
                return answer(store.save(uid, key, payload()))
            if method == 'DELETE':
                return answer(store.purge(uid, key) if params.get('purge') == '1' else store.trash(uid, key))
        if parts[2:] == ['restore'] and method == 'POST':
            return answer(store.trash(uid, key, restore=True))
        if parts[2:] == ['history'] and method == 'GET':
            return answer(store.history(uid, key))
        if len(parts) == 4 and parts[2] == 'history' and parts[3].isdigit() and method == 'GET':
            return answer(store.history(uid, key, int(parts[3])))
    if path == 'positions' and method == 'GET':
        return answer(store.positions(uid))
    if parts[0] == 'positions' and len(parts) == 2 and method in ('PUT', 'GET'):
        return answer(store.position(uid, parts[1], payload(65536) if method == 'PUT' else None))
    if path == 'search' and method == 'GET':
        kinds = set(params['kinds'].split(',')) if params.get('kinds') else None
        return answer(store.search(uid, params.get('q', ''), kinds))
    if path == 'usage' and method == 'GET':
        return answer(store.usage(uid))
    if path == 'files' and method == 'GET':
        return answer(store.file_list(uid))
    if path == 'uploads' and method == 'POST':
        return answer(store.upload_begin(uid, payload(65536)))
    if parts[0] == 'uploads' and len(parts) == 3 and parts[2] == 'complete' and method == 'POST':
        try:
            return answer(store.upload_complete(uid, parts[1]))
        except Problem as exc:
            # The discarded upload must be committed, so answer instead of rolling back.
            if exc.code in ('checksum_mismatch', 'not_a_pdf'):
                return answer({'error': exc.code}, exc.status)
            raise
    if parts[0] == 'uploads' and len(parts) == 2:
        if method == 'GET':
            return answer(store.upload_status(uid, parts[1]))
        if method == 'PUT':
            offset = params.get('offset', '')
            if not offset.isdigit():
                raise Problem('invalid_offset', 422)
            return answer(store.upload_append(uid, parts[1], int(offset), io.BytesIO(body), len(body)))
        if method == 'DELETE':
            return answer(store.upload_cancel(uid, parts[1]))
    if path == 'files' and method == 'POST':
        return answer(store.store(uid, io.BytesIO(body), len(body), mime))
    if parts[0] == 'files' and len(parts) == 2 and method == 'GET':
        return file_response(store.open_file(uid, parts[1]), headers.get('range'), params.get('name', ''))
    if parts[0] == 'files' and len(parts) == 3 and parts[2] == 'goodnotes' and method == 'POST':
        file, _, _ = store.open_file(uid, parts[1])
        check_archive(file.getvalue())
        file.close()
        return answer(store.inspect_goodnotes(uid, parts[1]))
    if path == 'export' and method == 'GET':
        key = params.get('id') or None
        if key and not ITEM_ID.fullmatch(key):
            raise Problem('invalid_id', 422)
        blob = store.export(uid, key)
        return 200, {'content-type': 'application/zip',
                     'content-disposition': f'attachment; filename="omni-research-{key or "library"}.zip"'}, blob
    if path == 'import' and method == 'POST':
        if mime != 'application/zip':
            raise Problem('zip_required', 415)
        check_archive(body, backup=True)
        return answer(store.restore(uid, body, overwrite=params.get('overwrite') == '1'))
    if path == 'collect' and method == 'POST':
        return answer({'removed': store.collect(uid)})
    raise Problem('not_found', 404)


def serve(directory, info, source):
    uid, method, target, headers = (info[k] for k in ('uid', 'method', 'path', 'headers'))
    if not isinstance(uid, str) or not re.fullmatch(r'[0-9]{9}', uid) or uid == '000000000':
        raise Problem('signed_out', 401)
    if headers.get('x-omni-user', uid) != uid or headers.get('x-quiz-uid', uid) != uid:
        raise Problem('signed_out', 401)
    secret = info.pop('key', None)
    if not isinstance(secret, str) or not re.fullmatch(r'[a-fA-F0-9]{64}', secret):
        raise Problem('storage', 500)
    cleanup = (method, target) == PURGE
    if not cleanup and (method not in ('GET', 'HEAD', 'POST', 'PUT', 'DELETE') or not target.startswith(PREFIX)):
        raise Problem('not_found', 404)
    path, _, query = target[len(PREFIX):].partition('?')
    params = dict(parse_qsl(query, max_num_fields=20))
    limit = BACKUP_LIMIT if (method, path) == ('POST', 'import') else BODY_LIMIT
    body = source.read(limit + 1)
    if len(body) > limit:
        raise Problem('size_limit', 413)
    if method == 'POST' and path in ('metadata', 'fetch-pdf'):
        if headers.get('content-type', '').partition(';')[0].strip().lower() != 'application/json':
            raise Problem('json_required', 415)
        if len(body) > 2048:
            raise Problem('size_limit', 413)
        data = json.loads(body.decode())
        if path == 'metadata':
            return answer(metadata(data.get('id')))
        match = re.fullmatch(r'https://arxiv\.org/pdf/(' + ARXIV + r')(?:\.pdf)?', data.get('url') or '')
        if not match:
            raise Problem('unsupported_source', 422)
        # Do not hold the storage lock during an outbound request.
        body = public_bytes('arxiv.org', '/pdf/' + match[1], 'application/pdf', FILE_LIMIT, 'download_failed')
        path, headers = 'files', {'content-type': 'application/pdf'}

    # Only the dedicated production volume or an isolated temporary test directory.
    resolved = directory.resolve()
    if (directory.name != 'research' or directory.is_symlink() or (directory / 'qa-research-v1').exists()
            or (resolved != Path('/data/research') and not any(
                resolved.is_relative_to(Path(base).resolve())
                for base in ('/tmp', '/var/folders', tempfile.gettempdir())))):
        raise Problem('storage', 500)
    root = directory / 'production-v1'
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    if root.is_symlink():
        raise Problem('storage', 500)
    account_id = sha256(b'omni/production/v1/' + uid.encode()).hexdigest()
    account, retired = root / account_id, root / (account_id + '.deleted')
    with os.fdopen(os.open(root / '.lock', os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600), 'wb') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if account.is_symlink() or retired.is_symlink():
            raise Problem('storage', 500)
        vault = Vault(account, uid, bytes.fromhex(secret))
        if cleanup:
            if vault.index.exists():
                vault.read(vault.index, b'index', DB_LIMIT)
            # UID values are never reused. Refuse requests racing a successful account deletion.
            retired.touch(mode=0o600)
            sync_dir(root)
            if account.exists():
                shutil.rmtree(account)
                sync_dir(root)
            return answer({'ok': True})
        if retired.exists():
            raise Problem('signed_out', 401)
        write = method not in ('GET', 'HEAD')
        if write:
            budget = SITE_LIMIT - sum(usage(p) for p in root.iterdir() if p != account and p.is_dir())
            if budget < 128 * 1024 and not account.exists():
                raise Problem('quota', 507)
        if not account.exists():
            account.mkdir(mode=0o700)
            sync_dir(root)
        usage(account)  # Reject symlinks before opening any account files.
        with closing(sqlite3.connect(':memory:')) as conn:
            try:
                database = AccountDB(vault, conn, uid)
                # A timeout can leave unpublished ciphertext. At this point the
                # previous index is authenticated and no other writer is active.
                if write:
                    for folder in (account, account / 'research', account / 'uploads'):
                        for abandoned in folder.glob('.stage-*'):
                            abandoned.unlink()
                with conn:
                    store = PrivateResearch(database)
                    if write:
                        store.upload_expire(uid)
                    result = dispatch(store, uid, 'GET' if method == 'HEAD' else method,
                                      path, params, headers, body)
                    del body
                    if len(result[2]) > BACKUP_LIMIT:
                        raise Problem('size_limit', 413)
                if write:
                    database.commit_snapshot(budget)
                elif store.upgraded_from:
                    # A read upgraded an existing library (for example rebuilt its search index).
                    # Keep the result so the migration runs once; if it cannot be saved now it is
                    # simply repeated, unchanged, on the next request.
                    try:
                        budget = SITE_LIMIT - sum(usage(p) for p in root.iterdir() if p != account and p.is_dir())
                        database.commit_snapshot(budget)
                    except Problem:
                        pass
                return result
            finally:
                if not vault.published:
                    for file in vault.pending:
                        file.unlink(missing_ok=True)


def main(directory, source, output):
    head = False
    try:
        line = source.readline(16385)
        if len(line) > 16384 or not line.endswith(b'\n'):
            raise Problem('invalid_request', 400)
        info = json.loads(line.decode('utf-8'))
        head = info.get('method') == 'HEAD'
        status, headers, body = serve(directory, info, source)
    except Problem as exc:
        status, headers, body = answer({'error': exc.code, **getattr(exc, 'detail', {})}, exc.status)
    except MemoryError:
        status, headers, body = answer({'error': 'size_limit'}, 413)
    except sqlite3.Error as exc:
        full = getattr(exc, 'sqlite_errorcode', None) == 13 or 'disk is full' in str(exc)
        status, headers, body = answer({'error': 'quota' if full else 'storage'}, 507 if full else 500)
    except (ValueError, TypeError, KeyError, OverflowError, AttributeError, RecursionError, zipfile.BadZipFile):
        status, headers, body = answer({'error': 'invalid_data'}, 422)
    except Exception:
        status, headers, body = answer({'error': 'storage'}, 500)
    headers.update({'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
                    'cross-origin-resource-policy': 'same-origin', 'content-length': str(len(body))})
    output.write(json.dumps({'status': status, 'headers': headers}).encode() + b'\n')
    if not head:
        output.write(body)


if __name__ == '__main__':
    os.umask(0o077)
    import resource
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    # Bound parser allocations from deeply nested JSON or unusually compressed ZIPs.
    if sys.platform == 'linux':
        soft, hard = resource.getrlimit(resource.RLIMIT_AS)
        if soft == resource.RLIM_INFINITY or soft > 256 * MIB:
            resource.setrlimit(resource.RLIMIT_AS, (256 * MIB, hard))
    main(Path(sys.argv[1]), sys.stdin.buffer, sys.stdout.buffer)

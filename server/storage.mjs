// Task 06: storage measured in the bytes actually stored (ciphertext included).
//
// Usage is computed from the stored rows themselves, so it is always equal to
// a full recount and cannot drift: a check and the write it guards run with no
// await in between, which SQLite serialises with every other writer. Quotas:
//   QL_USER_QUOTA_MB  per-account private storage (default 64 MiB)
//   practice progress may use PRACTICE_RESERVE more, so progress still saves
//   when an account is full of banks.
// When the volume is low (observer "low"), large uploads pause and progress
// keeps saving; when it is critical, only progress below 1 MiB is accepted.
// Over-quota accounts can always read, export and delete.
const MiB = 1024 * 1024;
export const PRACTICE_RESERVE = 16 * MiB;

export function storageService({sql, reject, config = {}, space = () => ({state: 'ok', free: null})}) {
  const quota = (config.userQuotaBytes ?? 64 * MiB);
  const one = (query, ...args) => sql(query).get(...args)?.n || 0;
  const hasOmni = () => !!sql("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='omni_documents'").get();
  function usage(uid) {
    const parts = {
      banks: one('SELECT coalesce(sum(length(CAST(payload AS BLOB))+length(CAST(summary AS BLOB))),0) AS n FROM banks WHERE uid=?', uid),
      versions: one('SELECT coalesce(sum(length(CAST(v.payload AS BLOB))+length(CAST(v.note AS BLOB))),0) AS n FROM bank_versions v JOIN banks b ON b.id=v.bank WHERE b.uid=?', uid),
      practice: one('SELECT coalesce(sum(length(CAST(payload AS BLOB))),0) AS n FROM practice WHERE uid=?', uid),
      templates: one('SELECT coalesce(sum(length(CAST(payload AS BLOB))),0) AS n FROM question_templates WHERE uid=?', uid),
      tickets: one('SELECT coalesce(sum(length(CAST(content AS BLOB))),0) AS n FROM tickets WHERE uid=?', uid),
      omni: hasOmni() ? one('SELECT coalesce(sum(length(CAST(payload AS BLOB))),0) AS n FROM omni_documents WHERE uid=?', uid) : 0
    };
    const files = parts.banks + parts.versions + parts.templates + parts.tickets + parts.omni;
    return {...parts, total: files + parts.practice, files, quota, practiceReserve: PRACTICE_RESERVE};
  }
  function site() {
    return {
      templates: one('SELECT coalesce(sum(length(CAST(payload AS BLOB))),0) AS n FROM question_templates'),
      private: one('SELECT coalesce(sum(length(CAST(payload AS BLOB))),0) AS n FROM banks') + one('SELECT coalesce(sum(length(CAST(payload AS BLOB))),0) AS n FROM bank_versions'),
      // Public copies stay after their author leaves, so they count for the site, not a person.
      public: one('SELECT coalesce(sum(length(CAST(payload AS BLOB))),0) AS n FROM published') + one('SELECT coalesce(sum(length(CAST(payload AS BLOB))),0) AS n FROM public_versions'),
      practice: one('SELECT coalesce(sum(length(CAST(payload AS BLOB))),0) AS n FROM practice'),
      omni: hasOmni() ? one('SELECT coalesce(sum(length(CAST(payload AS BLOB))),0) AS n FROM omni_documents') : 0
    };
  }
  /** kind: 'bank' (uploads, versions), 'ticket', or 'practice'. previous: bytes this write replaces. */
  function require(uid, kind, incoming, previous = 0) {
    const disk = space();
    if (disk.state === 'critical' && !(kind === 'practice' && incoming <= MiB)) {
      reject(507, '服务器存储空间告急，暂时只保存练习进度。请先导出备份，稍后再试', {'Retry-After': '3600'}, {retryAfter: 3600});
    }
    if (disk.state === 'low' && kind === 'bank') {
      reject(507, '服务器存储空间紧张，上传暂停，练习进度照常保存。请稍后再试', {'Retry-After': '3600'}, {retryAfter: 3600});
    }
    const u = usage(uid);
    if (kind === 'practice') {
      if (u.practice - previous + incoming > Math.max(0, quota - u.files) + PRACTICE_RESERVE) reject(507, '个人存储已满，练习记录无法再保存。请导出备份后清理历史或删除不用的私有题库');
      return u;
    }
    if (u.total - previous + incoming > quota) {
      reject(507, '个人存储已满（' + (u.total / MiB).toFixed(1) + ' / ' + (quota / MiB).toFixed(0) + ' MiB），请导出后删除旧版本或不用的私有题库');
    }
    return u;
  }
  return {usage, site, require};
}

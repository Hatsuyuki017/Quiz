# 运维手册：核对、备份、监控、预算与回滚

本文件对应任务书 01–06、22、23。所有生产设置都标为“待核实”，除非有人在生产环境实际查看并签名。不要按默认值打勾。

## 01 生产入口与权限核对表

| 项目 | 期望 | 结果 | 负责人 | 日期 |
|---|---|---|---|---|
| Pages `study.hatsuyuki.app` | HTTPS，发布版本与 `pages.yml` 最近一次成功运行一致，只含 `tools/pages.py` 筛选的文件 | 待核实 | | |
| 账号站 `account.hatsuyuki.app` | HTTPS，`/api/health` 的 `X-Quiz-Revision` 等于发布提交，`/api/ready` 为 200 | 待核实 | | |
| 公共 API `api.hatsuyuki.app` | 只读、去凭据：`/api/me`、`/api/rankings/*` 返回 404，`/api/public` 为 200 | 待核实 | | |
| 备用入口 `hatsuyuki-backend.onrender.com` | 与主域执行相同权限政策 | 待核实 | | |
| 持久盘 | `DATA_DIR=/data`，实际容量与已用空间写入此表 | 待核实 | | |
| 代理与来源地址 | 仅当代理覆盖传入地址且服务不能被直连时设 `TRUST_PROXY=1`（见 DEPLOYMENT.md） | 待核实 | | |
| 站长账号 | 已激活；激活配置已从环境移除；TOTP 已启用；备用码离线保管 | 待核实 | | |
| 代码托管与部署账号 | 双重验证、最少权限；`RENDER_DEPLOY_HOOK`、`DATA_KEY`/`RENDER_DATA_SECRET`、`BACKUP_KEY` 分开保管 | 待核实 | | |
| 校园共享出口 | 同一出口 300 次/10 分钟的来源预算、按账号 12 次登录预算，可用 `QL_LIMITS` 调整 | 待核实（需实际高峰数据） | | |

自检命令（只读，不带 Cookie）：`python3 tools/verify_release.py <提交SHA> --entries`。

## 02 备份与恢复

目标：最大可丢数据 24 小时，恢复时长 4 小时（起步值，按需调整）。建议每日一次、重大迁移前一次、保留 30 天、每月演练一次。

```sh
# 生成与 DATA_KEY 不同的备份密钥，单独保管（不要放进仓库或部署日志）
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
# 在线一致性备份（SQLite backup API）→ AES-256-GCM 加密文件，写入 metadata.last_backup
BACKUP_KEY=… node tools/backup.mjs backup --data /data --out /backups --keep-days 30
# 在隔离目录恢复：完整性与外键检查、执行迁移、清空会话与验证码、重放备份之后的退出与注销请求、推进已发号序列，排行榜保持关闭
BACKUP_KEY=… node tools/backup.mjs restore --in /backups/<file>.qlbak --to /restore --journal <异地日志副本> --live-db /data/ledger.sqlite   # 原库还在时
BACKUP_KEY=… node tools/backup.mjs restore --in /backups/<file>.qlbak --to /restore --journal <异地日志副本> --expect-seq N [--expect-uid M] # 原库已失时，N/M 取自监控留存的 privacySeq 与 issuedUid
# 核对 DATA_KEY、样本解密、排行榜汇总与事实一致、无孤儿记录、隐私日志重放完整；通过后才重开排行榜和普通登录
DATA_KEY=… node tools/backup.mjs verify --data /restore                                   # 重新读取恢复时记下的原库路径；原库已失则不通过
DATA_KEY=… node tools/backup.mjs verify --data /restore --live-db /data/ledger.sqlite      # 或显式给出原库（同时推进已发号上限）
DATA_KEY=… node tools/backup.mjs verify --data /restore --expect-seq N [--expect-uid M]    # 或给出监控最新留存的编号与已发号上限
```

**恢复到切换的顺序**：先**真正停止原站写入**并保持到切换结束，再恢复，再 `verify`，最后切换。停写只有两种办法：直接停服务，或用 `WRITES_PAUSED=1` 重启原站进入只读维护（所有非 GET 请求返回 503 和 `Retry-After: 120`，退出参榜、注销、登录、注册、练习保存都在内；读取照常）。`RANKINGS_PAUSED=1` 与 `MAIL_PAUSED=1` 只停榜单计分和发信，**不停止**退出参榜、注销等写入，不能当作停写手段。`verify` 在核验候选副本时会先暂停普通登录和榜单（`rankings_open=0`、`login_hold=1`），并在检查 `DATA_KEY` 和解密样本**之前**读取并持久化独立来源带来的最新目标 `privacy_target`（取历史高水位与当前值的最大值）以及最大已发号上限（包括原库直到核验阶段才可读的情况，亦可通过 `--expect-uid` 补充）；若无法从原库读取最大发号或独立证据不可读，则标记 `verify_needs_evidence=1` 并中止锁定，下一次核验必须重新提供可读的 `--live-db` 或 `--expect-seq`（不能凭旧缓存值或默认重试放行）。无论密钥错误、密文损坏、原库不可读还是重放未追平，副本均保持锁定，仅在全部检查通过后才重新开放。恢复事务同步推进 `sqlite_sequence`（`users`）与 `reserved_uid`，确保不复用已发出的 UID；重放 `account-deleted` 时同时写入 `research-retire:<9位UID>` 清理标记。

恢复库的 `metadata` 分开记多组防降级字段：`privacy_seq` 是**实际重放到**的编号（重放不完整时就是备份点，一条都不算已应用），`privacy_target` 是已观察到的最高独立目标编号，`privacy_source` 是它的来源（原库路径或 `expect-seq`），`snapshot_issued_uid` 是原快照实际发号上限（核验通过并开放后移除），`reserved_uid` 是恢复或核验后预留的最高账号编号。因此对一个未通过核验的恢复库再做备份并重新恢复时：（1）新备份头只记录真正已应用的 `privacy_seq`，且内部的 `privacy_target` 与 `reserved_uid` 单调继承，传更旧的 `--expect-seq`（如 `0`）也不能降级放行；（2）区分了 `snapshot_issued_uid` 与预留的 `sqlite_sequence`，补齐完整日志与原库重新恢复时，快照后新增用户的日志行不会因预留号被误判为损坏。`--expect-seq 0` 是有效的可信编号（站点从未写过隐私日志且未曾观察到更高目标），只有完全不给才判为 `unanchored`。独立编号恰好等于备份点且不低于已有 `privacy_target` 时，日志副本可以不存在：备份之后没有任何退出或注销，重放视为完整。

隐私日志重放位置：服务端每写一行退出、重新参加或注销日志，都在同一事务里把 `metadata.privacy_seq` 加一并写进该行的 `seq`；备份文件头记录 `privacySeq`（备份已包含到第几条）；`/api/owner/metrics` 返回当前 `privacySeq`，请让监控定时留存这个数（与日志副本分开存放）。恢复时必须给出与日志副本无关的最新编号：原库还在时用 `--live-db`（只读打开原库读取），否则用 `--expect-seq`，取监控留存的最近值。**不得用日志副本自己的末行编号**，否则过期副本会被当成完整日志。只有日志存在、从备份点之后连续无缺号、末条不早于该编号时才算完整重放；没有给出编号时判为 `unanchored`。重放前逐行校验必填字段：`uid` 为正整数，`action` 只能是 `rankings-on`、`rankings-off`、`account-deleted`，参榜事件带 `version ≥ 1`，`at` 为时间戳；任一行缺字段或无法解释即判 `corrupt`，一条都不重放、已应用编号不推进，`verify` 不通过。快照里不存在的账号：编号大于备份已发出的最大账号编号（快照的 `sqlite_sequence`）才是备份后新注册的合法账号，其日志行跳过并计入 `absent`；编号不大于它而快照里没有，说明副本损坏，同样判 `corrupt`。

任何恢复完成后，除站长外的登录和注册都暂停（`metadata.login_hold=1`），排行榜保持关闭，直到 `verify` 通过。重放不完整时输出 `ALERT:`、退出码 3、一条都不重放，`verify` 一律不通过。恢复先写临时文件，整次成功才改名为 `ledger.sqlite`；中途失败不留下可打开或可核验的数据库。找到完整日志或可信编号后，换一个空目录重新恢复。

新旧格式切换期：编号上线前做的备份没有 `privacySeq`，判为 `unverifiable`，只能用于人工取证，不能直接开放；上线后立即补做一次备份并开始留存 `privacySeq`。编号上线前写的日志行没有 `seq`，只允许出现在编号行之前，按时间重放。

恢复前先关闭发信（`MAIL_PAUSED=1`）、Omni 的 Outlook 后台同步和其他外联。恢复后核对：登录、私有库、练习、Omni 文档、已消费的备用码、已撤销的第三方授权。异地加密存放与定时任务需在托管平台配置，待环境核验。`/api/owner/metrics` 中的 `backupAgeHours` 超过 26 小时会触发告警。演练记录（`tests/backup.test.mjs` 自动执行一次）包含用时与还原点。

## 03 监控与告警

- `/api/health`：存活检查，不访问数据库。`/api/ready`：数据库可读、磁盘未告急才返回 200，否则 503，只给出 `ok/low/critical/fail`。
- `ACCESS_LOG=1`：每个请求一行 JSON（请求 ID、方法、路由模板、状态、耗时、字节）。不记录 Cookie、密码、验证码、OAuth 参数、邮箱、笔记、查询串或正文。按平台日志策略设置访问权限与保留期。
- `/api/owner/metrics`（站长）：按公开读取、登录、同步、投稿、排行榜、Omni 等分组的 p50/p95、401/403/409/413/429/5xx 计数、事件循环延迟、内存、主库与 WAL 大小、剩余空间、备份年龄、限流命中与存储总量。
- 告警：5xx 一分钟内达到阈值、磁盘偏低或告急、备份超期，同类 15 分钟内只发一次。写到 stderr；设置 `ALERT_WEBHOOK`（https）后同时 POST `{kind,detail,at}`。送达负责人的配置待环境核验。

## 04 限流与并发

预算以“名称:主体”计数，10 分钟窗口，返回 429、`Retry-After` 和 `retryAfter`。`QL_LIMITS='{"address":900,"login":20}'` 可按名称调整。计数在内存中，重启会清零；单实例时可接受，多实例需改为共享存储。先观察 `/api/owner/metrics` 的 `limits` 分布，再分阶段收紧。

## 05 发信预算

默认：同一收件地址冷却 60 秒、每日 5 封；每账号每日 10 封；每来源每日 20 封；全站每日 300 封。`QL_MAIL='{"daily":100}'` 调整，`MAIL_PAUSED=1` 或 `UPDATE metadata SET value='1' WHERE key='mail_paused'` 暂停。计数保存在数据库，重启不清零。目录补录：同校同院系待审合并，队列上限 `DIRECTORY_QUEUE_CAP`（默认 200），60 天未处理自动过期。人机验证需要外部服务，未接入（待集成）。

## 06 存储

个人配额默认 64 MiB（`config.userQuotaBytes`），按实际存储的密文字节计算，覆盖私有题库、版本、练习、工单与 Omni 文档；练习另有 16 MiB 预留。磁盘偏低时暂停上传、保留进度保存；告急时只接受 1 MiB 以内的进度写入。超额账号始终可以读取、导出和删除。用量由查询即时计算，永远等于重算结果。

## 22 迁移与回滚

`server/migrations.mjs` 记录版本、名称、校验和与时间（表 `schema_migrations`）。每步在 `BEGIN IMMEDIATE` 中执行，失败整体回滚，下次启动重试；已执行的步骤被修改会拒绝启动。

1. 迁移前：执行一次 02 的备份；在副本上运行新代码，比较 `inspect()` 的记录数、外键和样本解密。
2. 上线：新代码启动时自动迁移到最新版本。
3. 回滚条件：就绪检查持续失败、5xx 告警、登录或同步异常。迁移 1–8 只新增表、列和索引；迁移 9 重建了本分支新增的 `ranking_practice`（去掉指向 `ranking_rounds` 的级联外键，使例行清理后仍能认出同一练习轮次）并新增 `ranking_spent`（已清理轮次的登记标识）。这两张表正式版 `923b714` 都不读写，旧代码可以直接运行在新库上（`tests/migrations.test.mjs` 用基线提交实测；第四轮另按 `923b714 → 新版 → 923b714 → 新版` 实测登录、笔记、累计题量、外键与完整性），回滚代码不会覆盖新进度。
4. 无法安全降级时：先停服务或以 `WRITES_PAUSED=1` 只读维护停写，`MAIL_PAUSED=1` 停外联，保留新数据，再按 02 恢复。

## 停用开关

| 开关 | 效果 |
|---|---|
| `WRITES_PAUSED=1` | 只读维护：所有非 GET 请求返回 503（`Retry-After: 120`），含登录、退出参榜、注销与练习保存；读取照常。恢复切换时用它或停服务来停写 |
| `RANKINGS_PAUSED=1` | 榜单与计分返回 503，练习照常，退出选择与已有成绩保留。**不停止**退出参榜、注销等写入 |
| `MAIL_PAUSED=1` | 不发验证与重置邮件，登录与练习照常 |
| `QL_CONFIG.search=false`（`js/config.js`） | 隐藏“搜题”，选课与练习不受影响 |
| `QL_LIMITS` / `QL_MAIL` / `DIRECTORY_QUEUE_CAP` | 调整限流、发信与补录队列 |

## 23 发布检查

`python3 tools/check_workflows.py` 列出未固定到提交 SHA 的 Actions（`--strict` 当前仍报告 10 处未固定，属任务 23 未完成项，不能将绿色 CI 视作通过依据；清单见 `docs/Quiz-Agent-Handoff.md` §000000.5，待维护者在网页端或具备 `workflow` 权限的环境下核对后固定）。发布后运行 `tools/verify_release.py <SHA>`（备用入口，门禁）和 `--entries`（主域、公共只读域、静态站分别报告）。定时任务不发布 Pages 的情况以工作流 `pages` 作业条件为准。

# Quiz-Agent-Handoff · 32 项任务与双排行榜

**交付状态：待独立验收（第七轮）。** 本文是开发方自测记录，不代表最终验收通过。未部署到任何生产环境，未推送 `hatsuyuki-backend`，未合并 PR #6，未创建外部资源、未改线上配置、未轮换密钥、未运行生产迁移。全部测试使用临时数据库、虚构账号、模拟邮件与模拟 Outlook。

任务书原文保留在 [docs/Quiz-Agent-Prompt.md](Quiz-Agent-Prompt.md)，作为独立验收依据。

## 000000. 第六轮验收后的返工（2026-12-15）

依据：`Quiz-PR6-R6.md`（复验对象 PR #6 `7f9bc403821715679f15e80922655d1f7d14d01b`）与随附 `Quiz-PR6-R6-Evidence/`（四套旧检查 88 条 + 本轮 `boundary.py` 36 条 + `tworounds/trace.mjs`）。返工基于 `7f9bc40` 在分支 `claude/project-thread-2ng8bm` 上提交，经 PR #6 送审，**未合并、未部署**。本节优先于第 00000 节及以下旧记录，冲突处以本节为准。**交付状态：待独立验收（第七轮）。**

变更提交：`41cdcc270d3f1a9955a29b15377ff4ca1173e22d`（全部代码修复与 15 项新增自动化回归），以及本次文档提交（交接文档、`docs/OPERATIONS.md`、`docs/API.md`）。

### 000000.1 逐项修复与证据

“基线 `7f9bc40` 上失败”均为将两份新测试文件复制到独立只读检出 `7f9bc40` 后实际运行的结果：`tests/acceptance6.test.mjs` **0/9 通过（9/9 失败）**，`tests/acceptance6-ui.mjs`（`ACC6_ALL=1`）**0/6 通过（6/6 失败）**；在 `41cdcc2` 上分别为 **9/9 通过**与 **6/6 通过**。

| 报告项 | 变更 | 回归测试 | 包内复验与实测 |
|---|---|---|---|
| 一.1 错误 `DATA_KEY` 核验遗失更高目标序号、异常读取后默认重试放行（`restore-chain`） | `tools/backup.mjs` `verifyRestore` 在校验 `DATA_KEY` 与解密样本**之前**先读取并持久化 `privacy_target` 高水位与最大发号；若独立证据读取失败（如 `--live-db` 不可读），写入 `metadata.verify_needs_evidence='1'` 并锁定副本，后续默认重试拒绝信任旧缓存目标，必须重新取得独立可信证据 | `acceptance6.test.mjs`“wrong DATA_KEY with final expectSeq still persists privacy_target and stays locked on retry” | `boundary.py` `wrong-key-with-final-seq` 与 `correct-key-default-retry` 均 PASS（`privacy_target:2, login_hold:1, deletedLogin:503`） |
| 一.2 已锁定副本二次备份后用旧监控值 0 重恢复被放行（`restore-chain`） | `restoreBackup` 读取快照内已有 `metadata.privacy_target` 与 `reserved_uid`，以 `effectiveTarget = max(anchor, prevTarget)` 作为单调下界，不再被旧 `--expect-seq 0` 覆盖降级；补齐完整日志与原库后可正常恢复 | `acceptance6.test.mjs`“backing up a held copy and re-restoring with older monitor value stays locked until full replay” | `boundary.py` `backup-of-held-copy-stale-monitor`（锁定 503）与 `backup-of-held-copy-full-replay`（仅 `正常者` 上榜、注销 401）均 PASS |
| 一.3 核验时原库才可读导致复用 UID 5、二次重恢复误判快照后用户损坏（`live-at-verify`、`replay-uid`） | `verifyRestore` 同步读取 `--live-db` / 已记录原库 / `--expect-uid` 的最大发号并推进 `sqlite_sequence` 与 `reserved_uid`（无法确定时报错中止并保持锁定）；`restoreBackup` 新增 `metadata.snapshot_issued_uid` 区分原快照实际发号范围与恢复后预留号（核验通过开放后删除该标记），从未核验副本重恢复不再把快照后新增用户误判为 `corrupt` | `acceptance6.test.mjs`“verify with liveDb advances max issued UID…”、“re-restoring from an unverified held copy distinguishes snapshot UIDs from reserved UIDs” | `boundary.py` `live-at-verify`（新号 `000000006`, `reused:false`）与 `replay-uid` `from-held-copy`（`complete`, `verified:true`, `visible:['正常者']`）均 PASS |
| 二.1 两设备独立开轮在普通同步时被替换成同一轮（`tworounds/trace-2.log`） | `server/practice.mjs` `ops()` 在存在 `base < replacedRev` 时返回 `replaced:true`，`GET /api/practice` 在顶层（`data` 外）返回 `replacedRev`；`js/sync.js` `adopt()` 区分整份替换与普通增量合并：普通合并绝不替换用户当前进行中的独立轮次，也不因另一端结轮（云端 `round:null`）抹掉本端未完成轮次；`js/app.js` `syncAdopted()` 同轮引用不变时不重建 `#quiz` DOM | `acceptance6-ui.mjs` `tworounds-deterministic`（强制复现 `trace-2.log` 时序：A 在途草稿晚于 B 轮次提交、A 读到 B 轮次仍保 A，A 结轮后 B 读到 `null` 仍保 B，最终 6/6 且同题重复去重） | `extended.py` `two-rounds` PASS；`tworounds/trace.mjs` 连续 4 次（含实测捕捉 A 读 B 及 B 读 A）全部 **6/6** PASS |
| 二.2 开轮登记失败且两题已代存，A 先恢复漏计 B 题（`offline-start`） | `js/rankings.js` 在未取得服务端 `rk.id` 前保存原固定题单 `rk.it`（取得 `id` 后清理），随 `rankPending` 序列化合并，恢复登记时提交完整 `it` 而非本地 `Object.keys(rk.q)`；`js/validation.js` 与 `server/practice.mjs` 校验并合并 `it`（非法 `it` 直接拒收 400） | `acceptance6.test.mjs`“rank-pending preserves original fixed item list…”；`acceptance6-ui.mjs` `offline-start-A-and-B`（覆盖 A 先、B 先、重试去重及结轮后 Q3 `round_closed`） | `boundary.py` `offline-A`、`offline-B` 均 **2/2** PASS，无 `not_in_round` |
| 二.3 未交卷同一轮两页各交一题，计分 503 后关页第三端漏计（`active`） | `server/practice.mjs` 新增 `mergeActiveRound`/`mergeActiveRk`：同轮增量更新按题并集合并 `answers` 与 `rk`（`res`/`q`/`fp`/`id`/`closed`/`off`/`imported`），已终态结果不被旧待定覆盖，且即使后到请求的 `op.t` 更早仍保留其作答与待交，翻页位置与未答草稿按较新时间单独合并；`js/sync.js` 同步在客户端同轮合并（保护当前在答题目提交按钮不丢失） | `acceptance6.test.mjs`“same active round merges per-question answers and pending ranking state even out of timestamp order”；`acceptance6-ui.mjs` `active-parallel-and-healthy` | `boundary.py` `active` `parallel`/`serial`/`healthy` 全 PASS（结轮前 `roundAnswers` 与 `activeQueue` 均完整保留两题，结轮榜单 2/2）；`extended.py` `cross` PASS |
| 二.4 远端先重开参榜，慢设置返回前仅点选草稿导致返回后提交三题变成 0/0（`slow-pref`） | `js/rankings.js` 以 `unsubmitted(round, rk)`（零已提交作答）替代原 `untouched`（不再因本地点选草稿而放弃核对），并在异步核对期间通过 `quizBanner()` 显示 `.ranking-checking` 提示；核对返回后按服务端时钟（`begun >= pref.changed`）登记，未等核对完成即直接提交则仅计个人练习不追认 | `acceptance6-ui.mjs` `slow-pref-off-and-on`（覆盖缓存关/开先点选 3/3、核对横幅、核对前直接提交仅个人练习 0/0） | `boundary.py` `slow-pref` 六组（`offSlow`/`onSlow`/`offWait`/`onWait`/`neverOff`/`stillOff`）全 PASS |
| 二.5 `923b714` 已打开页面升级后对切换过参榜账号陷入自动重试循环（`rollover`） | `server/rankings.mjs` 对 `pref.version > 0` 且同时缺少 `prefVersion`/`started`/`age` 的旧版请求返回 **HTTP 426** `{error, reason:'client_refresh_required', refreshRequired:true}`（不返回触发旧页无限重试的 `{stale:true}`，也不放宽退出期校验）。旧页收到 426 后立即在 1 次请求停止、记录刷新提示 `rk.err` 并继续保留个人练习；刷新加载新页后 1 次成功 | `acceptance6.test.mjs`“legacy 923b714 page stops after one attempt on HTTP 426…”（加载真实 `923b714:js/rankings.js` 实测）及独立 Chrome 强断言脚本 `rollover-strong` | 见 000000.2 差异说明：`rollover` 原脚本 `always-on`/`new-page` PASS，`rejoined` 改为 426 安全拒绝（`attempts:1, hasId:false`），强断言确认个人练习 `1`、榜单 `0/0`、刷新后新轮 `1/1` |
| 三 跨端清空/导入后在回读慢网或一次 503 窗口内翻页复活旧草稿（`adopt-delay`） | `js/sync.js` 分离 `baseRev`（最近实际采纳版本）与传输 `rev`，收到 `reply.replaced` 后置 `mustAdopt=true`：窗口期丢弃旧轮次翻页 `round` 操作（不阻止新笔记/新作答等真实编辑），503/断网时显示“待恢复”/“同步冲突”（绝不显示“已同步”）并按退避自动重试回读直到采纳完成 | `acceptance6.test.mjs`“sync blocks stale round ops during slow/503 adopt after replacement while protecting new notes”；`acceptance6-ui.mjs` `adopt-delay-slow-and-503` | `boundary.py` `adopt-{clear,import}-{normal,slow,503}` 全部 **6/6** PASS |
| 四.1 首次读取练习失败后补读成功，确认框仍按空数据低报删除数（`preflight-retry`） | `js/app.js` `importBackup()` 在 `ensureLoaded()` 补读成功后重新计算 `QL.store.preflight(obj, text)`，确保确认框、覆盖前安全副本与写入版本一致 | `acceptance6-ui.mjs` `preflight-retry-and-template-second`（Part A） | `boundary.py` `preflight-normal`、`preflight-failure` 均 PASS（准确提示 `1 条现有笔记将被移除`、`lost:1`） |
| 四.2 首次联合导入被拒且练习或模板回读失败，直接第二次导入混存或下载被拒内容（`template-second`） | `js/sync.js` `sync.ready()`（`importReady()`）在 `unrestored`/`templates.restore`/`mustAdopt` 任一为真时返回 `false`；`ensureLoaded()` 同步恢复云端练习与模板两部分（任一失败则 `importBackup()` 直接中止，绝不弹窗或写入）；`drain()` 禁止在 `templates.restore` 时剥离模板单独写练习 | `acceptance6.test.mjs`“sync refuses partial second import until both practice and templates restore from cloud”；`acceptance6-ui.mjs` `preflight-retry-and-template-second`（Part B） | `boundary.py` `second-control`、`second-retry`、`second-practice` 全部 **3/3** PASS（安全副本含云端原笔记与原模板，联合保存两部分） |

### 000000.2 行为变更与 `rollover` 观察脚本差异说明

- **旧页面升级兼容（`rollover`）选择安全拒绝而非放宽校验**：`923b714` 旧页发出的 `POST /api/rankings/rounds` 仅含 `{nonce, items}`，不含 `prefVersion`、`started` 或 `age`，服务端无法在不削弱退出期防补记的前提下区分“重开后新轮”与“退出期开轮/在途请求”。因此对 `pref.version > 0` 的此类旧格式请求，服务端改为返回 **HTTP 426 Upgrade Required**（`reason: "client_refresh_required"`, `refreshRequired: true`），旧页在单次请求后立即终止（`attempts: 1`，消除死循环），`rk.err` 写入刷新提示，且个人练习照常保存到账号；从未切换过参榜的旧页（`pref.version === 0`）仍一次成功；用户刷新到新页面后一次登记并计分。
- **与原 `boundary.py` 的断言差异**：原 `boundary.py` 第 65 行对 `rollover` 的 `rejoined` 模式仍要求 `hasId: true && attempts == 1`，因此原样运行 `boundary.py` 会将此项标为 `CHECK`（35 PASS / 1 CHECK，原始日志中 `result {"mode":"rejoined","attempts":1,"hasId":false,"version":2}`，响应 `client_refresh_required`）。已补充同等强度的 Chrome 实测（`always-on` HTTP 200 / `attempts:1` / `1/1`；`rejoined` HTTP 426 / `attempts:1` / `hasId:false` / `rk.err` 含“刷新” / 个人保存 `personal=1` 且榜单 `0/0`；刷新后新轮 HTTP 200 / `attempts:1` / `personal=2` / `board=1/1`）及仓库自动化回归 `tests/acceptance6.test.mjs`。
- **同步与恢复协议补充**：`POST /api/practice/ops` 在早于整份替换时新增顶层 `replaced: true`；`GET /api/practice` 在存在整份替换记录时新增顶层 `replacedRev`（`data` 内部继续剥离，不暴露给页面快照/导出）；`rankPending` 未登记条目新增可选 `it`（固定题单，登记成功后移除）；`tools/backup.mjs verify` 新增可选 `--expect-uid M`，并维护内部元数据 `snapshot_issued_uid`、`reserved_uid`、`verify_needs_evidence`。

### 000000.3 测试证据（本地隔离环境，Node v26.15.0、Python 3.12.16、Google Chrome、Playwright、linkedom）

- **四套原检查（88/88 全保）**：
  - `verify.py`：**26 pass / 0 fail**
  - `extended.py`：**21 PASS / 0 CHECK**（含 `two-rounds` 6/6 与 `cross` 1/1）
  - `audit.py`：**22 PASS / 0 CHECK**
  - `followup.py`：**19 PASS / 0 CHECK**
- **第六轮新增套件与跟踪复跑**：
  - `boundary.py`（原脚本未改）：**35 PASS / 1 CHECK**（唯一 `CHECK` 为上述 `rollover` `rejoined` 改为 HTTP 426 安全拒绝，原脚本退出码 1、无执行错误；其余 35 项含 `restore-chain` 8/8、`replay-uid` 3/3、`offline-A/B` 2/2、`active` 3/3、`slow-pref` 6/6、`adopt-delay` 6/6、`preflight-retry` 2/2、`template-second` 3/3 全部 PASS）。
  - `rollover` 强断言实测：`always-on`（200, 1 次, 1/1）、`rejoined`（426, 1 次, `personal=1, board=0/0`, `rk.err` 提示刷新）、`reloaded`（200, 1 次, `personal=2, board=1/1`）全部 PASS。
  - `tworounds/trace.mjs`：连续 4 次实跑全部 **6/6** PASS（均实测捕捉到 A 读到 B 轮次或 B 读到 A 轮次后仍保持各自原轮次）。
- **全量联合 CI**（`tools/ci.py --omni <clean Omni@193b525> --site <empty dir>`）：退出码 **0**。Quiz Node **210/210**（201 + 本轮新增 9）、Quiz Python **12/12**、Omni Python **55/55**；全部 7 套 DOM 流程（含新增 `tests/acceptance6-ui.mjs` 6/6）、桌面与 Pixel 7 仿真 Chrome E2E、离线预览和 Pages 构建全部通过。
- **六人三榜复算与对照**：`scores.py` 三榜全 **MATCH**；`core-adapted.mjs` 5 课 919 题 1,993 项判题通过；`actual.mjs` 11 题型桌面与 Pixel 7 均个人 11/11、榜单 9/9、0 错误（登录可见、真实账号用户名、默认参榜、自由退出、单库正确率、全站按题次加权、精确 70% 门槛均保持）；`real-client.mjs` 重载 919/919、5,000 条历史答 10 题个人 55,035 B + 计分 1,269 B（+ 登记 343 B + 结轮 2 B）、搜索 p95 1.90 ms；`measure-sync.mjs` 空历史 32,245 B + 1,178 B，5,000 条历史 32,270 B + 1,179 B。

### 000000.4 兼容性与回滚说明

- **无新增数据库结构迁移**（保持 schema 9，与 `923b714` 及前版候选库完全兼容）。
- **在线升级期间的旧页（`923b714`）**：从未调整参榜的账号可无缝继续开轮与计分；曾退出并重开参榜的已打开旧页在新开轮时会收到 HTTP 426 停止重试，保留个人练习，刷新页面即切到新版并恢复计分。
- **回滚**：回退本次提交（`41cdcc2` 及本文档提交）即可恢复到 `7f9bc40`；`metadata` 中新增的 `snapshot_issued_uid`/`reserved_uid`/`verify_needs_evidence` 为辅助键值，不影响运行态表结构；若回滚期间账号曾有未登记轮次在 `rankPending` 中写入 `it`，回退后旧端不再读取 `it`（其余关于 `rankPending` 超过 20 轮及旧版丢弃 `unscored` 的既有回滚限制同 0000.5/00000.5）。

### 000000.5 原任务 23：严格工作流检查仍未固定的 10 个 Actions 引用（不可将绿色 CI 视作本项通过）

本机推送凭据缺少 GitHub `workflow` scope，无法推送对 `.github/workflows/pages.yml` 的修改，因此**本项明确仍未完成，绿色 CI 不代表任务 23 已通过**。`python3 -B tools/check_workflows.py --strict` 实测仍报告以下 **10 处未固定到提交 SHA 的引用**：

1. `.github/workflows/pages.yml:24` — `actions/checkout@v6`
2. `.github/workflows/pages.yml:45` — `actions/checkout@v6`
3. `.github/workflows/pages.yml:52` — `actions/setup-node@v6`
4. `.github/workflows/pages.yml:56` — `actions/setup-python@v6`
5. `.github/workflows/pages.yml:73` — `actions/upload-artifact@v4`
6. `.github/workflows/pages.yml:86` — `actions/upload-pages-artifact@v4`
7. `.github/workflows/pages.yml:101` — `actions/checkout@v6`
8. `.github/workflows/pages.yml:102` — `actions/download-artifact@v5`
9. `.github/workflows/pages.yml:138` — `actions/checkout@v6`
10. `.github/workflows/pages.yml:166` — `actions/deploy-pages@v4`

需由具备 `workflow` 权限的维护者在网页端或本地高权限凭据下核对对应提交 SHA 后固定（先前经 `git ls-remote` 查得的 7 个标签对应提交见 00000.6，固定前建议再次核对最新指向）。

### 000000.6 剩余风险与范围外事项

- **未完成任务 23（上列 10 处工作流引用未固定）**。
- **离线恢复无 `--live-db` 且未传 `--expect-uid` 时**：若原库已彻底丢失且运维未记录 `/api/owner/metrics` 的 `issuedUid`，仅凭隐私日志只能看到发生过隐私事件的账号编号，无法感知快照后“纯静默注册”的更高 UID；因此运维手册要求监控同时留存 `privacySeq` 与 `issuedUid`。
- **升级切换期旧页提示可见性**：`923b714` 旧页前端代码未将 `rk.err` 渲染成顶部横幅（只记录在 `rk.err` 并停止重试），需在升级公告或刷新后由新版页面承接完整提示。
- 其余原任务书 32 项中未纳入本轮返工范围的生产环境实检项（01/03–06 线上值核验与异地备份托管、实体手机 HTTPS 回归、20 两门中文课元数据补充、21 模块拆分等）仍同 00000.6。

## 00000. 第五轮验收后的返工（2026-12-15）

依据：`Quiz-PR6-R5.md`（复验对象 PR #6 `fbfec0b`）与随附 `Quiz-PR6-R5-Evidence/`（`verify.py` 26 条、`extended.py` 21 条、`audit.py` 22 条、`followup.py` 19 条）。返工基于 `fbfec0b` 在分支 `claude/project-thread-2ng8bm` 上提交，经 PR #6 送审，**未合并、未部署**。本节优先于第 0000 节及以下旧记录，冲突处以本节为准。**交付状态：待独立验收（第六轮）。**

变更提交：`002dd8c`（全部代码修复、额外排查项修复与 14 项新增回归测试），以及本次文档提交（交接文档、`docs/OPERATIONS.md`、`docs/API.md`）。

### 00000.1 逐项修复与证据

“基线 `fbfec0b` 上失败”均为将新测试复制到只读检出 `fbfec0b` 上实际运行的结果：`tests/acceptance5.test.mjs` **9/9 失败**，`tests/acceptance5-ui.mjs`（`ACC5_ALL=1`）**5/5 失败**；修复后全部通过。

| 报告项 / 排查项 | 变更 | 回归测试 | 包内复验 |
|---|---|---|---|
| 一.1 已知最新编号后再次核验退回旧值放行（`repeat-verify`）及传更低 `--expect-seq` 降级 | `tools/backup.mjs` `verifyRestore` 将 `metadata.privacy_target` 维护为单调递增高水位：`latest = max(storedTarget, observed)` 并立即持久化，后续默认核验或传入更低 `--expect-seq` 均不能降低要求或重新开放 | `acceptance5.test.mjs`“verify persists the highest observed trusted sequence and never downgrades on repeat verify” | `followup.py` `repeat-verify` PASS |
| 一.2 原库路径不可读及异常路径未重新上锁（`verify-io`） | `verifyRestore` 打开恢复副本后立即先暂停登录与榜单（`rankings_open=0`、`login_hold=1`），并在 `catch` 与解密失败等全部异常路径保持锁定，仅在全部检查通过后重新开放 | `acceptance5.test.mjs`“verify re-locks an already-verified copy when reading liveDb, key or ciphertext throws” | `followup.py` `verify-io` PASS |
| 一.3 恢复后复用已发出的账号编号（`issued-users`）及重放注销清理标记 | `restoreBackup` 取快照 `sqlite_sequence`、`max(users.uid)`、隐私日志全部合法条目的 `uid`、只读原库 `--live-db` 与可选 `--expect-uid` 的最大值推进 `sqlite_sequence`；重放 `account-deleted` 时同步写入 `research-retire:<9位UID>`；`/api/owner/metrics` 新增 `issuedUid` | `acceptance5.test.mjs`“restore advances sqlite_sequence past all known issued UIDs and marks replayed deletions for research cleanup” | `followup.py` `issued-users` PASS |
| 二.1 开轮登记请求在途延迟导致退出期作答补计（`latency-control`、`in-flight`） | `server/rankings.mjs` 账号调整过参榜开关（`pref.version > 0`）后，登记必须携带当前 `prefVersion`，不再用 `now() - age` 追认过期或缺失版本的在途请求；保留 `pref.version === 0` 首答路径（`notice`）及同版本 `age` 校验（`delayed`、`skew`）。`js/rankings.js` 仅对零作答零草稿的全新轮次在收到 `participation_changed` 后刷新设置并带原 `rk.s` 重试一次（保留 `cached` 6/6） | `acceptance5.test.mjs`“an in-flight registration carrying an old prefVersion is refused…”；`acceptance5-ui.mjs` `latency-control` | `followup.py` `latency-control` 两条 PASS；`audit.py` `cached`/`delayed`/`skew`、 `extended.py` `notice` 全 PASS |
| 二.2 本页缓存关闭状态导致远端重开后新轮漏计（`cached-off`） | `js/rankings.js` `attach()` 对无 `rk` 且未作答的新轮，见缓存 `!st.enabled` 不直接写 `rk.off`，改为先 `loadSettings(true)` 刷新后再决定参榜或关闭（刷新期间若已作答则不追认） | `acceptance5-ui.mjs` `cached-off` | `followup.py` `cached-off` PASS（两轮 6/6，三轮 9/9） |
| 二.3 甲先重连提前结轮导致乙已代存答案 `round_closed`（`first-A`） | `server/rankings.mjs` `finish()` 接入 `practice.read`，结轮前在事务内核对账号 `rankPending`（按 `id`/`nonce`/`ranking_practice` 匹配），若有尚未进入 `ranking_facts` 且未终态的代存题则不关闭并返回 `{ok:false,pending}`；`js/rankings.js` `drainOnce()` 合并并补交后再结轮（非计分题先同步 `ack` 防止循环） | `acceptance5.test.mjs`“finish refuses to close a round while the account copy still holds unscored pending answers”；`acceptance5-ui.mjs` `first-back-A` | `followup.py` `first-A`、`first-B` 均 2/2 PASS |
| 三 真实旧库（`923b714`）升级前已导入游客草稿仍能上榜（`guest-rollout`） | `server/practice.mjs` 写入内部字段 `roundChecked:true`（`visible()` 剥离，不暴露给前端与导出）；`createApp` 启动执行 `practice.checkLegacy()`（并由 `visible()` 兜底），对缺 `roundChecked` 的存量 `round` 按 `ranking_rounds` 核验来源：有对应服务端轮次则保留续练（`user-rollout` 1/1→2/2，并补连 `ranking_practice`），无法验证来源则标为 `personalOnly`（保留草稿但仅个人练习），无需新增迁移版本（保持 schema 9 兼容回滚） | `acceptance5.test.mjs`“upgrading a legacy database marks unverified rounds personal-only while keeping registered rounds active” | `followup.py` `guest-rollout`（0/0）、`user-rollout`（2/2）、`migrate-prev9` 与 `audit.py` `migrate-current` 全 PASS |
| 四.1 跨端清空/导入后旧端翻页复活旧草稿（`next-import`、`next-clear`） | `js/sync.js` `adopt()` 采纳远端数据后调用 `QL.app.syncAdopted()`（加载缺失题库、调用 `QL.quiz.restore()`、重置 `ui.pick`、重绘）；`js/quiz.js` `go`/`next`/`prev`/`jumpTab` 增加无活动轮次防护 | `acceptance5-ui.mjs` `late-next-clear-and-import` | `followup.py` `next-import`、`next-clear` 全 PASS |
| 四.2 初始读取模板 503 仍放行导入并只写练习（`initial-failure`） | `js/community.js` 暴露 `syncReady()`/`ensureLoaded()`；`js/app.js` `importBackup()` 在云端数据未读完时先尝试补读，失败则直接中止并提示（不弹确认框、不导出缺模板的安全副本）；`js/sync.js` `drain()` 禁止在 `templates.revision === undefined` 时剥离模板单独写练习 | `acceptance5.test.mjs`“sync refuses to strip templates during an import when initial template fetch failed”；`acceptance5-ui.mjs` `initial-failure` | `followup.py` `initial-control`、`initial-failure` 全 PASS |
| 四.3 损坏 `unscored` 绕过预检并使练习页崩溃（`proof-missing`） | `js/store.js` `preflight()` 将 `unscored` 纳入 `practiceProblem` 校验，`importAll()` 同步拒绝非法 `unscored`；`js/views.js` `oldAnswers()` 校验时间戳有效性，异常记录不抛 `RangeError` | `acceptance5.test.mjs`“unscored records missing t are rejected by preflight and importAll, and oldAnswers never throws on damaged storage” | `followup.py` `proof-missing`、`proof-valid` 全 PASS |
| 附带排查：按需加载统计 `245/919`（#17）、旧稿 `counts().graded` | `js/views.js` `agg()` 统计未加载懒课程的已存 `stats`；`js/quiz.js` `counts()` 将 `versionChanged` 未判分作答分离到 `ungraded` | `acceptance5.test.mjs`“agg includes stored stats from unloaded lazy courses and counts separates ungraded old drafts from graded” | `real-client` 重载后 `919/919`；`version-single` `graded:0, ungraded:1` |

### 00000.2 有意改变的旧约定

- **计分登记版本要求**：账号从未调整过参榜开关（`pref.version === 0`）时仍接受无 `prefVersion` 登记（保留慢网首答）。一旦发生过参榜开关变更（`pref.version > 0`），服务端不再允许用 `age` 或 `started` 替代缺失或过期的 `prefVersion`；未携带当前 `prefVersion` 一律返回 `{stale:true, reason:'participation_changed', prefVersion}`。`tests/acceptance3.test.mjs` 与 `tests/acceptance4.test.mjs` 中两处直接断言“跳过 `prefVersion` 或用旧 `prefVersion` 建轮成功”的旧服务端用例已按新契约更新并附注释。
- **结轮接口**：`POST /api/rankings/rounds/{id}/finish` 当账号 `rankPending` 仍有该轮未计分代存题时返回 `{ok:false, pending:[…]}` 而非关闭轮次；无未计分代存题时照常关闭并返回 `{ok:true}`。
- **恢复核验与指标**：`verifyRestore` 持久化观察到的最高可信序号 `privacy_target` 并在核验开始及异常路径锁定副本；`restoreBackup` 新增可选 `--expect-uid` 并推进 `sqlite_sequence`；`/api/owner/metrics` 新增 `issuedUid`。
- **内部字段 `roundChecked`**：`practice` 密文内部新增 `roundChecked:true` 用于识别存量旧库轮次，`GET /api/practice` 剥离，不改变外部接口结构或数据库 schema 版本（保持 schema 9）。
- **页面新增文案**：`js/i18n.js` 新增 `import.err.notLoaded`（中英文）；`QL.quiz.counts()` 新增 `ungraded` 字段。

### 00000.3 验收脚本适配

**零适配。** 包内 `verify.py`、`extended.py`、`audit.py`、`followup.py` 及其全部脚本原样运行，未做任何修改。

### 00000.4 测试证据（本地隔离环境，Node v26.15.0、Python 3.12.16、Google Chrome、Playwright、linkedom）

- **`followup.py`（本轮补测）**：**19 PASS / 0 CHECK**（基线 `fbfec0b` 为 8 PASS / 11 CHECK）。
- **`audit.py`（第四轮套件）**：**22 PASS / 0 CHECK**；四份观察日志（`guest-memory`、`refuse-template`、`version-longnote`、`version-single`）均人工复核通过。
- **`extended.py`（第三轮套件）**：**21 PASS / 0 CHECK**。
- **`verify.py`（第二轮套件）**：**26 pass / 0 fail**。
- **全量联合 CI**（`tools/ci.py --omni <clean Omni@193b525> --site <empty dir>`）：退出码 0。Quiz Node **201/201**（192 + 新增 9）、Quiz Python **12/12**、Omni Python **55/55**；DOM 冒烟、排行榜 DOM、第二/三/四/五轮验收 DOM、桌面 Chrome 与 Pixel 7 仿真 E2E、离线预览和 Pages 构建全部通过。
- **附加校验**：`scores.py` 三榜全 MATCH；`core-adapted.mjs` 1,993 项判题通过；`actual.mjs` 11 题型桌面与 Pixel 7 均个人 11/11、榜单 9/9、0 错误；`real-client.mjs` 重载后显示 `919/919`（原 `245/919`），5,000 条历史答 10 题个人 55,035 B + 计分 1,614 B，搜索 p95 1.8 ms；`measure-sync.mjs` 空历史 32,245 B + 1,178 B，5,000 条历史 32,270 B + 1,177 B；`tools/check_workflows.py --strict` 因本机 OAuth 凭据无 `workflow` 权限未修改 `.github/workflows/pages.yml`，仍报告 10 处未固定 SHA（见 00000.6）。

### 00000.5 部署前提与回滚

- **无新增数据库结构迁移**（保持 schema 9）。上线后启动时自动扫描存量 `practice` 行并对无服务端 `ranking_rounds` 证据的旧轮次标记个人练习，正常账号已登记轮次不受影响。
- **回滚**：回退本次代码提交（`002dd8c` 及本文档提交）即可。`metadata.legacy_rounds_checked` 与密文内 `roundChecked` 被旧代码忽略或清除，无表结构不兼容；原 0000.5 所述关于 `rankPending` 超过 20 轮与旧代码丢弃 `unscored` 的回滚限制仍适用。
- **运维监控**：建议与 `privacySeq` 一并定时留存 `/api/owner/metrics` 的 `issuedUid`，以便原库离线恢复时传入 `--expect-uid`。

### 00000.6 仍未处理的事项

- **工作流 Actions 固定（任务 23）**：推送凭据缺少 `workflow` 权限，未在本次推送中改动 `.github/workflows/pages.yml`（`check_workflows.py --strict` 仍报 10 处）。经 `git ls-remote` 核对的 7 个对应提交 SHA 已列出供维护者在网页端或带 `workflow` 权限的环境下替换：`actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803`（v6）、`actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38`（v6）、`actions/setup-python@ece7cb06caefa5fff74198d8649806c4678c61a1`（v6）、`actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02`（v4）、`actions/upload-pages-artifact@7b1f4a764d45c48632c6b24a0339c27f5614fb0b`（v4）、`actions/download-artifact@634f93cb2916e3fdff6788551b99b062d0335ce0`（v5）、`actions/deploy-pages@d6db90164ac5ed86f2b6aed7e0febac5b3c0c03e`（v4）。
- 其余同 0000.6 中未进入本轮范围的原 32 项（生产环境核验 01/03–06、异地备份托管配置、08–12 部分扩展项、20 两门中文课 387 题元数据补充、21 模块拆分、24 真机 HTTPS 回归、25 填空自评、换版取旧版判分等）。原 0000.6 中“刷新后统计 245/919”本轮已解决。

## 0000. 第四轮验收后的返工（2026-12-14）

依据：`Quiz-PR6-R4.md`（复验对象 PR #6 `fe8f523`）与随附 `Quiz-PR6-R4-Evidence/`（`verify.py` 26 条、`extended.py` 21 条、`audit.py` 22 条与 4 份人工观察）。返工基于 `95ee814`（`fe8f523` 合并正式分支 `923b714`，无冲突），在分支 `claude/project-thread-2ng8bm` 上提交，经 PR #6 送审，**未合并、未部署**。本节优先于第 000 节及以下旧记录，冲突处以本节为准。**交付状态：待独立验收（第五轮）。**

变更提交：`95ee814`（合并 `hatsuyuki-backend` 的 `923b714`）、`f7be252`（全部代码修复与 29 项回归测试），以及本次文档提交（交接文档、`docs/OPERATIONS.md`、`docs/API.md`）。

### 0000.1 逐项修复与证据

“95ee814 上失败”均为把新测试复制到 `95ee814` 的检出上实际运行的结果：`tests/acceptance4.test.mjs` 22 条全部失败，`tests/acceptance4-ui.mjs` 7 段（`ACC4_ALL=1` 逐段运行）全部失败；修复后全部通过。

| 报告项 | 变更 | 回归测试 | `audit.py` |
|---|---|---|---|
| 一.1 手册的暂停方式仍可写入，二次核验失败后旧副本仍开放（`cli-freeze`） | `verify` 不通过时把恢复副本重新关榜并冻结普通登录（`rankings_open=0`、`login_hold=1`），即使它此前核验通过；`DATA_KEY` 不符同样处理。新增只读维护开关 `WRITES_PAUSED=1`：所有非 GET 请求返回 503 与 `Retry-After: 120`（退出参榜、注销、登录、练习保存都在内）。手册 §02 改为“停服务或 `WRITES_PAUSED=1`”，并写明 `RANKINGS_PAUSED`/`MAIL_PAUSED` 不停写 | “a restored copy that fails its repeat verification is closed and held again”“read-only maintenance (WRITES_PAUSED)…” | `cli-freeze` 两条 PASS |
| 一.2 隐私日志缺字段仍判完整（`journal-fields`） | 重放前逐行校验：`uid` 正整数、`action` ∈ {rankings-on, rankings-off, account-deleted}、参榜事件 `version ≥ 1`、`at` 为时间戳；任一行不合格即 `corrupt`，一条不重放，已应用编号不推进。快照里没有的账号：编号大于快照 `sqlite_sequence` 才是备份后新注册（`absent`），否则判 `corrupt` | 缺 `uid`、缺 `action`、未知 `action`、缺 `version` 各 1 条；“an account missing from the backup is legitimate only when it was created after it” | `journal-fields` 三条 PASS |
| 二 R10 设置迟到、设备快一分钟（`delayed`、`skew`） | 页面不再把迟到读到的参榜版本写进轮次。登记带 `age`（本页时钟量出的开局至今毫秒数），服务端用自己的时钟换算开局时间，不受设备时钟偏差影响。规则：开局前读到的版本仍是当前版本则计；否则开局早于最近一次变更即 `participation_changed`；**版本相符但开局早于该版本生效**（只能是事后填入的版本）也判 `participation_changed` | “a setting read late does not vouch for a round begun while away”；UI“delayed” | `delayed`、`skew` 两条 PASS |
| 二 R05 远端重开后再开新轮（`cached`） | 版本过期但开局晚于变更的新轮直接计分；登记回复带 `prefVersion`，页面发现版本不同即重读设置，无需访问个人页 | “a page with an old cached setting counts the rounds it starts after the change”；UI“cached” | `cached` PASS（6/6） |
| 二 R04、29 清理过期轮次（`retention`） | 迁移 9：重建 `ranking_practice`，去掉随计分轮次级联删除的外键（用户删除仍级联）；新增 `ranking_spent(uid, nonce)`，例行清理前记下被清理轮次的登记标识。原 nonce 或同一练习轮次再登记都返回 `stale / round_closed`。累计成绩不动 | “after routine clean-up the same practice round registered again stays closed” | `retention` PASS（1/1） |
| 二 R11 旧版导入后升级（`legacy-guest`、`legacy-off`） | 服务端整份写入不再相信页面标志：轮次与账号已存的轮次不同（开始时间或轮次标识不同）就标记为个人练习（`rk.off`、`rk.imported`）；同一轮次保留原状态，已标记的轮次不会被后来的写入去掉标记 | “a whole-record write marks a round the account does not hold as personal practice”；UI“legacy-import” | `legacy-guest`、`legacy-off` PASS（0/0） |
| 二 R14 两端续同一轮分别答题（`shared-round`） | 待计分答案按**轮次 + 题目**合并（服务端与页面都改），页面按题确认（`ack`/`rankAck`：“nonce 题目键”），服务端保留最近 500 条已确认记录（`rankAcked`，读取接口不返回），旧列表不能复活已确认题 | “two devices answering different questions of one round keep both”；UI“shared-round” | `shared-round` PASS（2/2） |
| 二 R14 第 21 轮（`round-limit`） | 代存上限由 20 轮 / 64 KB 提高到 100 轮 / 160 KB。超出时不截断：已存的轮次保留，新轮次只留在页面，操作结果 `full`（整份写入返回 `rankFull:true`），结算页改为“请勿关闭本页”的警告，不再说可以离开 | “21 unconfirmed rounds are all kept; past capacity the page is told”；UI“round-limit”“capacity” | `limit-control`、`round-limit` PASS（20/20、21/21） |
| 三 模板回读暂时失败（`template-retry`） | 被拒导入的模板在读回失败时隔离：页面显示“未恢复”，从不发送；“同步 / 获取更新”时用读到的云端模板替换 | VM“a refused import whose templates cannot be read back is quarantined…” | `control`、`template-retry` PASS |
| 三 两条迟到编辑（`late-two`） | 每个增量操作带入队时版本 `base`，重发不变；服务端按 `min(base, revision)` 判断，排队后才发出的旧编辑判 `stale`。整份写入成功后，其后入队的操作改用新版本。页面收到 `stale` 会读取账号副本 | 服务端“an edit queued before another page's import…”；VM“queued edits carry the revision they were made on” | `late-one`、`late-two` PASS |
| 三 答案 A→B→A（`version-steps`） | 旧稿保留（`keepStale`）不再调用计分，只记 `not_counted / version_changed`；计分按实际作答版本：草稿带书写时版本，与轮次登记时版本不符不计 | VM“a draft written on a middle version never enters the ranking flow” | `version-control`、`version-steps` PASS（0/0） |
| 观察 访客空间耗尽前后的笔记（`guest-memory`） | 本机存储记下“只在页面内存”的键，读时不被磁盘旧值遮住；导入回滚分别保存并恢复磁盘、页面内存与缓存对象 | VM“a guest import rolled back keeps the newer note that only the page held” | 回滚后本页 611 字符、磁盘 10 字符；刷新后 10（未落盘部分页面已警告） |
| 观察 模板写入被拒（`refuse-template`） | 带模板的导入改为**一次请求、同一事务**保存练习与模板（`POST /api/practice` 带 `templates`），两者都成功才返回 `templatesRevision`，任一半被拒两者都不改 | 服务端“an import that brings templates saves them with its records, all or nothing”；VM“a template refusal during an import replaces nothing…” | 适配后：整份导入被拒，提示“已恢复云端原记录”，刷新后原笔记、原模板，已同步 |
| 观察 原笔记 19,995 字符（`version-longnote`） | 旧版作答不再追加到笔记，改存练习记录里独立的 `unscored`（≤200 条、每条 ≤4,000 字），随同步、导出；题目下“旧版作答（未判分）”列出 | “answers kept for an earlier version of a question are stored apart from notes”；UI“version-single” | 交卷保存成功，轮次结束，笔记仍 19,995 字符，0/0 |
| 观察 单题提交旧稿仍有自评按钮（`version-single`） | 只显示未判分原因与保存位置，不显示自评按钮；答题卡标“未判分” | VM“an old draft handed in alone is kept ungraded with no self-assessment”；UI“version-single” | 适配后：自评按钮 0 个，个人 0、榜单 0/0 |

### 0000.2 有意改变的旧约定

- **恢复**：格式错误的日志行（例如 `version` 不是数字）原来让恢复中途抛错，现在判 `corrupt` 并保留副本、不重放、不通过核验。`backup.test.mjs` 对应断言改为 `corrupt`，“中途失败不留下数据库”这条断言保留，改用外键损坏的快照触发，测试内有注释。`verify` 不通过会重新关榜并冻结登录。
- **只读维护**：新开关 `WRITES_PAUSED=1`。
- **计分登记**：可选字段 `age`；回复多 `prefVersion`；版本相符但开局早于该版本生效判 `participation_changed`。
- **整份写入**：账号未持有的轮次一律成为个人练习。这同样适用于非导入的整份写入（409 后选“用本页覆盖”、首次读取失败后的保存），只影响另一设备续练时是否计分，本页已登记的轮次照常计分。
- **待计分答案**：按轮次 + 题目合并；新页面用 `ack`/`rankAck`，旧页面的 `drop`/`rankDone` 仍按轮次删除；上限 100 轮 / 160 KB；新结果 `full`、`rankFull`。
- **导入模板**：整份写入可带 `templates`，与练习同一事务。旧服务端忽略该字段，页面随后按原方式单独发送模板。
- **增量操作**：可选字段 `base`。
- **旧稿留存**：从“追加到笔记”改为“旧版作答”记录（`unscored`）。`acceptance3.test.mjs`“stays findable”的断言改为查该记录并确认笔记未改，测试内有注释。提示文字 `quiz.staleDrafts`、`quiz.changedDraft` 随之更新，新增 `quiz.keptOld`、`quiz.oldAnswers`、`quiz.ungraded`。
- **迁移 9**：重建本分支新增的 `ranking_practice`，新增 `ranking_spent`（见 0000.5）。
- 其余旧断言未删改；`tests/ranking-site.mjs` 未改。

### 0000.3 验收脚本适配

`verify.py`、`extended.py` 及其 `cases/` 未改。`audit.py` 的 `new/` 中 3 个脚本在副本中适配，原包未动：

- `migrate-current.mjs` 第 59 行：候选版本的结构版本由 8 改为 9（新增迁移 9）。其余步骤与断言不变。
- `template-retry.mjs` 只改 `refuse-template` 模式：导入不再单独调用模板接口，改为在带 `templates` 的练习写入上模拟“模板容量不足”（413，`part: templates`）。不适配时，被模拟拒绝的接口不会被调用，导入整体成功（笔记与空模板都保存），也属于“整体成功”，但不再演练拒绝。
- `version-steps.mjs` 的 `single` 模式：自评按钮已按报告要求去掉，脚本改为先数按钮（0 个），有按钮才点击。不适配时该步等待 7.5 秒超时。

原样运行 `audit.py`：21 PASS、1 CHECK（`migrate-current` 的结构版本常量），执行错误 `migrate-current`、`version-single`，原因同上。

### 0000.4 测试证据（本地隔离环境，Node 24.24.0、Python 3.13、linkedom 0.18.15、Playwright 1.63、Chrome for Testing 158）

- `audit.py`：`95ee814` 基线 **8/22**（与报告一致）；修复后适配运行 **22 PASS / 0 CHECK，无执行错误**。
- `verify.py`：**26 pass / 0 fail**。`extended.py`：**21 PASS / 0 CHECK**。
- 四份人工观察与 `extended.py` 要求人工复核的“旧稿留存”：见 0000.1 末四行；旧稿现在在该题的“旧版作答”记录里找回，笔记不变。
- 全量 CI `python3 tools/ci.py --site <空目录>` 退出码 0：Node **192/192**（170 + 新增 22）、Python 12/12；DOM 冒烟、排行榜 DOM、第二轮复验 DOM、第三轮验收 DOM、第四轮验收 DOM（7 段）、浏览器桌面与 Pixel 7 流程、离线预览与 Pages 构建通过。
- **正式版升级与回退**（`migrate-current` 适配版）：`923b714` 建库（结构 7）→ 候选版（7→9）→ 回退 `923b714` 运行在结构 9 的库上 → 再升候选版。四次登录 200、笔记保留、累计题量 1、2、3、4，完整性 ok、外键错误 0；旧代码运行期间练习轮次映射保留，再升级后同一练习轮次仍回到原计分轮次。
- **恢复切换**：报告的 `cli-freeze` 流程（只开 `RANKINGS_PAUSED`/`MAIL_PAUSED`）：二次核验失败后，第一份副本普通登录 503（原为 200，已注销账号可登录）；先停服务再恢复的对照只显示正常者，已注销者 401。改用 `WRITES_PAUSED=1` 的同一流程：切换窗口内退出参榜、注销都返回 503，两次核验都通过，副本与原站一致。
- **恢复演练**（上轮 9 种情形的同一脚本）：输出与第三轮逐行相同。
- **Chrome 双会话**：`audit.py` 的 `shared-round`（同一账号两个浏览器上下文）、`late-one`/`late-two`（两个标签）、`cached`、`delayed`、`skew`、`round-limit`；`verify.py` 的 `duplicate-ui`、`browser-edge`、`browser-click`；`extended.py` 的 `cross`、`rank3`、`two-rounds`、`same-tab`，均用本地 Chrome 跑通。

### 0000.5 部署前提与回滚

**部署前提**（均需用户授权；合并到 `hatsuyuki-backend` 即自动发布到生产）：

1. 发布前按 §22 做一次备份。迁移 9 在启动时自动执行，只重建 `ranking_practice`（本分支新增、生产没有）并新增 `ranking_spent`。
2. 监控留存 `privacySeq` 的要求不变（§02）。以后的恢复切换用 `WRITES_PAUSED=1` 或停服务停写。
3. 缓存的旧页面可继续使用：不发 `age`/`base`/`templates` 时服务端按原规则处理，旧页面的导入轮次由服务端标记为个人练习。

**回滚**：回退 `f7be252`（文档提交可一并回退）。迁移 9 的两张表留在库里无害：`923b714` 不读写它们（已实测），`fe8f523` 写入 `ranking_practice` 的列不变。注意两点：

- 回滚后的旧代码只接受 ≤20 轮、≤64 KB 的待计分代存。某个账号在新版下积累了超过 20 轮未确认的答案时，旧代码会拒绝该账号的练习保存。回滚前先确认计分服务正常、待发队列已送达，或在回滚后让该用户导出备份。
- 旧代码保存练习记录时不保留 `unscored`，回滚后第一次保存会丢掉“旧版作答”记录（需要时先导出备份）。待计分的已确认记录 `rankAcked` 同样丢弃，不影响计分（服务端按事实表去重）。

### 0000.6 仍未处理的事项

- **旧页面缓存**：`923b714`、`fe8f523` 的缓存页面在页面内存里仍会给导入轮次登记、按设备时钟发 `started`（无 `age`），上线后缓存失效即消失。
- **共享轮次被一端提前结束**：一台设备已结束该轮（finish 已送达）时，另一台设备稍后送达的答案按 `round_closed` 不计。
- **轮次进行中系统时钟回拨**：`age` 用开局时记下的本页时间计算，进行中时钟回拨会使开局显得更晚。
- **两台旧页面同一毫秒开局**、**换版取旧版**、**异地日志与独立监控同时滞后**、**浏览器原生离开确认**：同 000.7。
- **磁盘紧张（507）**：带模板的导入现在整体被拒，原来是练习保存、模板被拒。
- 原 32 项中的其余未完成工作不变，见 00.6（含 17“刷新后统计 245/919”、23 工作流 10 处未固定提交）。

## 000. 第三轮验收后的返工（2026-12-14）

依据：`Quiz-PR6-Acceptance.md`（复验对象 PR #6 `b5c2684`）与随附 `Quiz-PR6-Evidence/`（`verify.py` 26 条、`extended.py` 21 条）。返工基于 `b5c2684`，在分支 `claude/project-thread-2ng8bm` 上提交，经 PR #6 送审，**未合并、未部署**。本节优先于第 00 节及以下旧记录，冲突处以本节为准（第 0000 节更新）。

变更提交：`1cfd6fd`（四类阻断、三条边界与 18 条回归测试）、`c76090f`（`extended.py` 在负载下暴露的同毫秒两轮合并、人工复核发现的旧稿提示文字，及 3 条回归测试），`f909c63`（运维手册 §02 与本节）、`0125994`（合并 `hatsuyuki-backend` 新增的 `e3e972b` Omni 发布，解决 `server/policy.mjs` 冲突：保留本分支 32 KiB 注册体积与基线新增的 `omni.agent` 路由），以及本次文档更新。以下测试先在 `c76090f` 上取得；合并后在 `0125994` 上重跑全量 CI、`verify.py`、`extended.py` 与恢复演练，结果相同（Node 用例数因基线新增测试变为 170）。

### 000.1 四类阻断问题

“旧版失败”均为把新测试复制到旧提交的检出上实际运行得到的失败，不是推断。

| 组 | 变更 | 回归测试（旧版失败 → 现在通过） | 补充检查 |
|---|---|---|---|
| 一 恢复后重新公开（02、29、R15） | `tools/backup.mjs`：恢复库分开记 `privacy_seq`（**实际重放到**的编号，不完整时就是备份点）、`privacy_target`（恢复时给出的独立最新编号）、`privacy_source`（原库路径或 `expect-seq`）。备份头只读 `privacy_seq`，所以对未通过核验的恢复库再备份，新文件头仍是 2，从它恢复会继续要求 2 之后的日志。`verify` 重新取最新编号（这次给出的 `--live-db`/`--expect-seq` 优先，否则重读记下的原库；原库已不在且没给编号则不通过），最新编号大于已重放编号就不通过、继续停用普通登录与榜单 | `backup.test.mjs`“applied and target sequences are kept apart; verify compares again; a verified zero counts”（`b5c2684` 上失败） | `restore-cycle` 两条、`restore-cutover` 两条 PASS |
| 二 同轮再计分、关闭期间补记（R04、R10、R11） | 切换参榜不再清空 `rk`：关闭时只置 `rk.off`，**一轮中任何时刻关闭过就整轮不计**，重新加入也不把它当新轮；导入标志、轮次标识随之保留。服务端新表 `ranking_practice`（迁移 8）把“练习轮次”（开始时间 + 本轮随机标识）映射到唯一计分轮次，任何页面换 nonce 重登记都回到原轮次，已答题返回 `duplicate`。登记不带参榜版本时，开始时间早于最近一次参榜变更即 `stale / participation_changed`，不建轮次 | `acceptance3.test.mjs`“a practice round keeps one ranking round…”“after leaving and rejoining…”“a page that never read its setting…”；`acceptance3-ui.mjs` 切换同轮（1/1，主动新开才 2/2）、导入标志保留（3/3） | `cross` R04、`rank3` R10/R11 PASS |
| 三 有效新轮漏记、误报已保存（14、15、R14） | 账号里的待发答案改为**按轮次合并**：操作 `rank-pending` 带 `{list, drop}`，只替换本页自己的轮次、删除已完成的轮次；整份保存同样合并，并带 `rankDone`（≤50 个已完成 nonce）。发送循环每页串行，按条目身份确认和移除，在途登记不重复发送。结算页只有同步状态为“已同步”才说个人记录已保存；首读失败、未恢复或重试中显示“个人记录未确认保存…请勿关闭本页” | `acceptance3.test.mjs`“two devices keep each other's unconfirmed rounds…”“two rounds begun in the same millisecond…”；`acceptance3-ui.mjs` 两次联网后第二轮仍在队列并最终 6/6、首读失败不说“可以离开”、同毫秒两轮各自登记 | `one-device`、`two-rounds`、`same-tab` 两条、`read` PASS |
| 四 导入失败丢记录、换版判分（13–16） | 访客导入超额回滚时同时恢复页面内存、各键的本机持久化与 `store.persisted`，并重新载入当前轮，再答一题为 21 条。`prefsProblem()` 逐项预检嵌套的 `prefs.setup`（范围、顺序、数量、题型、标签、难度、单元），写入前拒绝；载入时对异常字段安全规范化。整份替换未完成时暂停模板上传，云端拒绝后重新读回云端模板。被拒的旧整份写入只撤回它自己，其后的清空照常发送。服务端整份替换记下 `replacedRev`，基于更早版本的轮次位置判 `stale`。草稿按**每次书写时**的题目版本（`r.dm`）判断：新版展示后首填或重选按新版判分并计入个人记录；改版前写的旧稿单题提交与整卷交卷同一规则：不判分、不计统计和榜单，原答案追加到该题笔记“[旧版作答，未判分 日期] …”可找回；该题的提示改为说明这一点，不再称“将按新版判分” | `acceptance3.test.mjs` 访客回滚、嵌套偏好、模板、在途导入后清空、迟到位置、新版草稿判分、旧稿单题同规则且留存；`acceptance3-ui.mjs` 旧稿提示 | `guest`、`prefs`、`templates`、`concurrent`、`late-clear`、`late-import`、`fresh`、`revise` PASS |

### 000.2 其余三条边界

- **开关与榜单状态**：进入榜单页、账号页各重读一次参榜设置；另一设备退出后，本机开关、个人页与榜单都显示未参与。`acceptance3-ui.mjs`“remote opt-out”（`b5c2684` 上超时失败）。
- **登记限流**：登记遇 429 时记下 `Retry-After`（会话存储），计时器、交卷、重连、刷新以及待发轮次的补登记都等到期限。`acceptance3-ui.mjs`“registration Retry-After”（`b5c2684` 上第二次登记在 14 ms 发出）。
- **可信序号为零**：`--expect-seq 0` 与原库编号 0 都是已验证的编号，只有完全不给才判 `unanchored`；编号等于备份点时允许日志副本不存在。`backup.test.mjs` 同上一条。

### 000.3 有意改变的旧约定

- **恢复编号**：`expectSeq` 未给出改用 `null` 表示，0 是有效值。`backup.test.mjs` 两处“未给出编号”的旧用例原来传 0，已改为 `null` 并加注释，断言（`unanchored`、不放行）不变。恢复库的 `privacy_seq` 含义从“目标编号”改为“已应用编号”，目标另存。恢复与核验须用同一版本的 `tools/backup.mjs`。
- **核验再比对**：`verify` 不再只看恢复时存下的标志，会重新读取最新编号。原库在恢复后被删除时须给 `--expect-seq`。
- **切换参榜**：旧约定为关闭再开启后同一轮可重新登记；新约定为该轮不再计分，要主动开始新一轮。
- **计分登记**：请求多两个可选字段 `started`、`practice`；练习轮次多一个可选字段 `rid`，`rk` 多 `s`、`r`。
- **待发答案**：`rank-pending` 从“整表替换”改为“按轮次合并”。`recheck.test.mjs` 中第二轮写的“空列表清除”用例改为用 `drop` 清除，标题同步修改，测试内有注释。练习记录多可选字段 `rankDone`。
- **访客导入失败**：旧约定页面保留导入内容（仅磁盘回滚）；新约定页面同时回到原记录。`import.test.mjs` 一条断言从“页面显示导入的笔记”改为“页面显示原笔记”，测试内有注释。
- **整份替换**：服务端保存 `replacedRev`，读取接口不返回。
- **个人保存提示**：只认“已同步”。
- **旧稿提示**：题目改答案前写下的草稿，题目页显示新文案 `quiz.changedDraft`；其余情况沿用 `quiz.changedAnswer`。
- 其余旧断言未删改。`tests/ranking-site.mjs` 只新增故障开关（`opts.gate`、`opts.fail`、`view.respond`、`view.lastBody` 等）。

### 000.4 验收脚本

本轮没有改动包内任何脚本（`cases/` 与原包逐字节相同），`browser-click.mjs` 第 111 行沿用验收方上轮的适配。脚本与日志只在 `/tmp`，仓库未收录。

### 000.5 测试证据（本地隔离环境，Node 24.24.0、Python 3.13、linkedom 0.18.15、Chrome for Testing 158）

- `verify.py`：**26 pass / 0 fail**。
- `extended.py`：**21 PASS / 0 CHECK，无脚本错误**（`b5c2684` 基线 6 / 21）。在 `1cfd6fd` 上第一次全量运行为 20/21：`two-rounds` 在负载下报“independent exercise IDs required”，原因是 `1cfd6fd` 只按开始时间识别练习轮次，两台设备同一毫秒开始的两轮被并成一轮（单独重跑两次均通过，属于时序问题）。`c76090f` 加入本轮随机标识后再跑全量得到上述结果。
- 报告要求人工复核的五项（取自 `c76090f` 上的 `extended.py` 日志）：
  - 单题判分（`single.log`）：旧稿原样单题提交不判对错，个人历史 0、榜单 0/0，本轮继续；题目页显示旧稿专用提示。
  - 旧稿留存（`unchanged.log`）：整卷交卷后个人历史与榜单都为 0；原答案写入该题笔记，随练习记录同步和导出。脚本不读取笔记，由 `acceptance3.test.mjs` 断言。
  - 开关文字（`cross.log`）：另一设备退出后，榜单显示“你已关闭参榜，不在榜单中”，榜单页开关和个人页均为“当前：已退出排行榜”。
  - 等待时间（`cross.log`）：登记返回 429、`Retry-After` 5 秒，观察期内只发出 1 次登记（0 ms）；`b5c2684` 为 0、2,504、2,895 ms 三次。
  - 可信零序号（`restore-cycle.log`）：`zero-live` 与 `zero-explicit` 均为 `complete`，核验通过，普通登录 200。
- 全量 CI `python3 tools/ci.py --site <空目录>` 退出码 0：Node 168/168（合并后 170/170）、0 跳过；Python 12/12；DOM 冒烟、排行榜 DOM、第二轮复验 DOM、第三轮验收 DOM（8 段）、浏览器桌面与 Pixel 7 流程、离线预览与 Pages 构建通过。
- 新增回归测试 21 条：`tests/acceptance3.test.mjs` 12 条、`tests/acceptance3-ui.mjs` 8 段、`tests/backup.test.mjs` 1 条。`1cfd6fd` 中的 18 条逐条在 `b5c2684` 上确认失败；`c76090f` 补的 3 条在 `1cfd6fd` 上确认失败（同毫秒两轮的服务端与页面各 1 条针对 `1cfd6fd` 引入的问题；旧稿提示一条在 `b5c2684` 上也失败）。
- Chrome 双会话：`verify.py` 的 `duplicate-ui`、`browser-edge`、`browser-click` 与 `extended.py` 的 `cross`、`rank3`、`two-rounds`、`same-tab` 用真实 Chrome 两个浏览器上下文跑通。
- 隔离恢复演练（临时目录、虚构账号、命令行 `backup/restore/verify`；备份时编号 2，之后一次退出、一次注销、一个新号退出，原库到 5）：

| 方式 | 结果 |
|---|---|
| 完整日志 + `--live-db` | 退出码 0，`complete`，重放退出 1、注销 1、跳过新号 1；核验前登录 503，核验通过后正常者 200、已注销者 401 |
| 过期副本 + `--live-db` | 退出码 3，`behind`，不重放，核验不通过，仍 503。恢复库 `privacy_seq` 2、`privacy_target` 5 |
| 对上一行的恢复库再备份 | 新文件头 `privacySeq` 2（不是 5）；用完整日志从它恢复：`complete`，重放退出 1、注销 1，核验通过 |
| 过期副本、无编号 | 退出码 3，`unanchored`，不重放，核验不通过 |
| 恢复完成后原站又有一人退出 | 不带参数的 `verify` 重读原库：已应用 5、最新 6，不通过（退出码 1） |
| 再备份后无新事件、日志副本不存在、`--expect-seq` 等于备份点 | `complete`，核验通过 |
| 从未写过隐私日志的新站，`--expect-seq 0` | `complete`，核验通过；不给编号仍退出码 3 |

### 000.6 迁移、兼容与回滚

- **迁移 8** 只新增表 `ranking_practice(uid, started, practice, round_id)`，外键随计分轮次级联删除。旧代码不读这张表、跳过未知的迁移版本，可直接运行在新库上（`tests/migrations.test.mjs` 的基线回滚用例照常通过）。迁移 8 的定义在 `1cfd6fd` 之后改过（加入 `practice` 列）。`1cfd6fd` 未交付，生产与验收方都没有执行过；如有人用 `1cfd6fd` 建过本地测试库，请删除重建。
- **旧页面兼容**：缓存的旧页面不发 `started`/`practice`，登记照旧；它发的 `rank-pending` 没有 `drop`，服务端按合并处理，已完成的轮次由新页面送达时得到 `duplicate` 后移除。没有 `rid` 的旧轮次按开始时间识别。
- **回滚**：回退 `c76090f`、`1cfd6fd` 两个代码提交即可（文档提交可一并回退），`ranking_practice` 留在库里无害。回滚后恢复本轮修复前的行为（第三轮报告的各条反例会重新出现）；已写入笔记的“旧版作答”文字保留为普通笔记。恢复工具回滚后，用新版工具做的恢复库须用新版工具核验，不要混用。
- 上线前仍须按 `docs/OPERATIONS.md` §02 让监控留存 `privacySeq`，并按新写的顺序先停写再恢复与核验。

### 000.7 仍未处理的事项

- **换版取旧版**：报告建议优先取有权访问的旧版题目判分。本轮没有实现取回旧版；改版前写的旧稿不判分，原答案写入该题笔记。
- **异地日志与独立监控同时滞后**：两者一起过期时无法与真实的安静期区分，只能靠操作规则（先停写、编号取自独立监控）防范。
- **没有 `rid` 的旧轮次**：两台旧页面在同一毫秒开始的两轮仍会合并为一轮（上线后旧页面缓存失效即消失）。
- **浏览器原生离开确认**：与报告相同，关页测试由脚本直接关闭标签，没有检验浏览器原生确认框。
- 原 32 项中的其余未完成工作不变，见 00.6。

## 00. 第二轮验收后的返工（2026-12-14）

依据：`Quiz-Recheck.md`（复验对象 PR #6 `c823ad9`）与随附 `Quiz-Recheck-Evidence/`（`verify.py` 26 条独立检查）。返工基于 `c823ad9`，在分支 `claude/project-thread-2ng8bm` 上提交，经 PR #6 送审，**未合并、未部署**。本节优先于第 0 节及以下旧记录，冲突处以本节为准（第 000 节更新）。

变更提交：`fd32044`（第 6 组）、`ffa389a`（第 1–5 组）、`a4edf53`（回归测试及测试暴露的问题）、`e06650a`（离线预览构建）。

### 00.1 六组阻断问题

“旧版失败”均为把新测试放到 `c823ad9` 的检出上实际运行得到的失败，不是推断。

| 组 | 变更 | 回归测试（`c823ad9` 失败 → 现在通过） | `verify.py` |
|---|---|---|---|
| 1 同轮同题两端计两次（R04、27、29） | `server/rankings.mjs` 登记先按 nonce 找已有轮次；`js/rankings.js` 收到 `stale` 时把本轮标为已结束、未发答案记“不计”，**不再生成新 nonce**。只有用户开始新练习才产生新轮次 | `recheck-ui.mjs` 组 1：甲端登记被挂起、乙端续练同轮并交卷，放行后仍 1/1，甲端未另登记；随后用户新开一轮才 2/2 | R04 PASS |
| 2 旧草稿与退出期间作答补分（R10、R11、26–29） | 导入的轮次写入 `rk = {off, imported}`，永不登记，徽标“导入的轮次不计排名”；该标记随练习记录同步，换设备也不登记。登记带 `prefVersion`，与当前参榜版本不符返回 `stale / participation_changed`，**不建轮次** | `recheck.test.mjs`“a registration carrying an old participation version…”；`recheck-ui.mjs` 组 2a（导出含草稿→交卷 2/2→导入再交卷仍 2/2，0 次登记）、组 2b（另一端关闭再开启后重连仍 0/0，原因 `participation_changed`） | R11 两条、R10 PASS |
| 3 榜单旧响应覆盖当前页（R10、30、31） | 每次读榜带序号与“账号/榜种/题库/页码”键，离开、重进、换榜、换库（含下拉框 change 事件）都作废旧请求并清空游标代数；只接受最新一次读取 | `recheck-ui.mjs` 组 3（迟到响应不再显示已退出者，重进会重新读取）、组 3b（换库不提示“名次已变化”，迟到的正确率响应不覆盖数量榜） | R10、31、30 PASS |
| 4 导入失败与同步状态（13–16） | 访客导入超额：先删掉本次已写入的键释放空间，再写回原值（`importRolledBack`）。云端拒绝导入且重读失败时状态持续显示“未恢复…”，`retry()` 读回后才“已同步”。整份替换带代数 `fullGen`，导入发送中点清空，以清空为准。新 `prefsProblem()` 预检偏好字段（`import.err.prefs`）。全量保存保留服务端 `roundEnded`。改答案前写的草稿交卷时原样保存、不判分、不进个人统计与榜单，结算提示 `quiz.staleDrafts` | `recheck.test.mjs`：偏好预检、访客额度回退 20 条、未恢复状态、导入中清空、全量保存保留结束标记、旧草稿不判分 | 13 四条、16、19 PASS |
| 5 慢网、关闭标签、重试提示（R01、R14、14、31） | 设置未读到时照常登记并显示内置说明，首答不丢；登记回复在设置未就绪时不再报错。待发答案同时写入账号练习记录（`rankPending`，操作 `rank-pending`），新标签或其他设备接着发；登出清除本标签会话存储中的待发答案。结算页分开说个人与排名状态，个人未保存时提示先导出、勿关页。排名与个人同步的 Retry-After 存入会话存储，刷新、手动同步、重连、`retry()` 都不提前发送；计时器提前触发时重新等待 | `recheck-ui.mjs` 组 5a（设置延迟时首题前有说明、首答 1/1）、5b（关闭标签后新标签补交 3/3，记录随后清空）、5c（刷新后等待期内 0 次计分请求；登出后不留待发答案）；`recheck.test.mjs`“a manual sync during a Retry-After wait…”、“pending ranking answers are stored…” | R01 两条、R14 三条、14 PASS |
| 6 恢复核验误放行（02、29、R15） | `tools/backup.mjs`：必须给出日志之外的最新编号（`--live-db` 只读打开原库，或 `--expect-seq` 取监控留存值），否则判 `unanchored`、不重放、不放行。任何恢复在 `verify` 通过前都暂停普通登录。先写临时文件，整次成功才改名，失败不留可核验的库。备份后新建账号的日志行跳过并计入 `absent`。`/api/owner/metrics` 返回 `privacySeq` | `backup.test.mjs`：`unanchored`、核验前 503、备份后新号 `absent:2`、失败恢复目录为空且 `verify` 抛错 | R15 四条 PASS |

### 00.2 有意改变的旧约定

- **导入轮次**：旧约定为导入时剥除 `rk`（`rankings-ui.mjs` 断言云端 `round.rk` 为 `undefined`）；新约定只保留 `{off:true, imported:true, res:{}}`，不含队列、轮次标识与答案，否则换设备会把导入轮次当新轮登记。该断言已改为精确比较这个标记，测试内有注释。
- **同步快照保留 `rk`**：`exportAll({sync:true})` 供账号同步用，保留计分状态；用户下载的备份仍剥除。
- **恢复**：完整重放后也要 `verify` 通过才恢复普通登录；`restore` 必须带 `--live-db` 或 `--expect-seq`。
- **R01 设置未就绪路径**：按“默认参与”先登记，说明用内置文案显示到用户确认为止。
- **待发答案**：练习记录多一个可选字段 `rankPending`（≤20 条、≤64 KB，前后端同规则校验），一个新操作 `rank-pending`。
- **全量保存的 `roundEnded`**：只在已有轮次被结束时补记，避免普通全量保存制造结束标记。
- **登出后的会话存储**：清除待发答案；只保留服务端要求的等待截止时间（数字，不含答案），避免重新登录立即重发。
- 其余旧断言未删改；`rankings-ui.mjs` 的页面脚手架原样移到 `tests/ranking-site.mjs` 共用，只新增故障开关（`gate`、`fail`、共享会话）。

### 00.3 验收脚本适配

`cases/browser-click.mjs` 一行：原脚本等待导入的轮次出现 `rk.id`，新约定下导入轮次永不登记、没有 `rk.id`，改为等待 `rk` 存在。场景与预期（再次交卷仍 3/3）不变。其余 25 条原样运行。适配只在 `/tmp` 的副本中，仓库未收录验收脚本。

### 00.4 测试证据（本地隔离环境，Node 24.24.0、Python 3.13、linkedom 0.18.15、Chrome for Testing 158）

- `verify.py`：**26 pass / 0 fail**（`c823ad9` 基线为 11 / 15）。
- 全量 CI `python3 tools/ci.py --site <空目录>` 退出码 0：Node 155/155、0 跳过；Python 12/12；DOM 冒烟、排行榜 DOM、第二轮复验 DOM 流程、浏览器桌面与 Pixel 7 流程、离线预览与 Pages 构建通过。
- 新增回归测试 17 条（`tests/recheck.test.mjs` 9 条、`tests/recheck-ui.mjs` 8 段），逐条在 `c823ad9` 上确认失败。
- `rankings-ui.mjs` 中 429 用例原先偶发超时（计时器比 `Date.now()` 早 1 ms 触发后不再重试），修复后连跑 6 次通过。
- 双设备浏览器流程：`verify.py` 中 `duplicate-ui`、`browser-edge`、`browser-click` 用真实 Chrome 双窗口跑通。
- 隔离恢复演练（临时目录、虚构账号、命令行 `backup/restore/verify`；备份时编号 2，之后一次退出、一次注销、一个新号退出）：

| 方式 | restore | 核验前登录 | verify | 核验后 |
|---|---|---|---|---|
| 完整日志 + `--live-db` | 退出码 0，`complete`，重放退出 1、注销 1、跳过新号 1 | 503 | 通过 | 正常者 200，已注销者 401 |
| 过期副本 + `--live-db` | 退出码 3，`behind`，不重放 | 503 | 不通过 | 仍 503 |
| 过期副本、无编号 | 退出码 3，`unanchored`，不重放 | 503 | 不通过 | 仍 503 |

### 00.5 迁移与回滚

- 无表结构变更。服务端新增可选请求字段 `prefVersion`、练习记录可选字段 `rankPending` 与操作 `rank-pending`、`metadata.login_hold` 已有键的新用法、站长指标的 `privacySeq`。
- 回滚：回退以上四个提交即可。旧客户端不发 `prefVersion`，服务端照旧处理；旧代码会忽略 `rankPending` 字段，其中未发出的答案不再补交（不影响已计成绩）。回滚后，已标为导入的进行中轮次会在旧代码下重新登记计分，即恢复本轮修复前的第 2 组问题。
- 上线前须按 `docs/OPERATIONS.md` §02 让监控开始留存 `privacySeq`，否则只能用 `--live-db` 恢复。

### 00.6 仍未完成的原任务（与报告“原 32 项还要追踪”一致，本轮未改）

- 01、03–06：生产入口、负责人核对、告警、限流、发信和全站存储需环境核验。
- 02：异地备份、定时、保留与告警需在托管平台配置；`privacySeq` 的监控留存需运维接入。同一份过期异地副本配一个同样过期的 `--expect-seq` 时无法与真实的安静期区分，只能靠“编号取自独立监控”的操作规则防范（见 OPERATIONS §02）。
- 07：权限表完整覆盖。08–12：站长最小权限、再验证与会话界面、自习注册、导出、审核页和内容预算。
- 13–16：401 保护、整份记录写盘、跨版本恢复旧版题目（本轮对改答案的旧草稿采取“原样保存、不判分、提示”，没有取回旧版题目）。
- 17 刷新后统计 245/919；18 审核分页与按 ID 续取；20 两门中文课 387 题缺四类标注。
- 21–25：模块拆分、Omni 统一迁移、真机与 HTTPS 联动、工作流 10 处依赖未固定提交；25 自动填空仍计为自评。
- 26–31：事实存储预算、中英文计分说明。
- 32：任务书原 `check-quiz-core.mjs` 加载依赖过旧（见 0.6）。

## 0. 独立验收后的返工（2026-12-14）

依据：`Quiz-Acceptance.md`（验收提交 `6cf5d60`）与随附 `Quiz-Acceptance-Evidence/`。返工基于 `6cf5d60`，在分支 `claude/project-thread-2ng8bm` 上逐项提交，经 PR 送审，**未合并、未部署**。本节优先于下文旧记录；下文与本节冲突处以本节为准。**交付状态：待独立验收。**

### 0.1 阻断项

“旧版失败”均为在修复前代码上实际运行新测试得到的失败（单独回退相关文件复跑），不是推断。

| 阻断项 | 变更（提交） | 回归测试（旧版失败 → 新版通过） | 复测脚本 | 迁移与回滚 |
|---|---|---|---|---|
| 14、15 同步丢笔记、429 被新编辑缩短 | `js/sync.js`：发过的操作冻结 ID 与文本（`tried`），之后的编辑以新 ID 衔接 `prev`；429 记 `notBefore`，`schedule()` 不早于它（`6bc032b`） | `practice-ops.test.mjs`：“a lost reply never lets a later edit reuse the sent op id…”、“a new edit during a 429 wait does not shorten Retry-After” | `lost-reply.mjs` 页面与服务端均为 `second`；`retry.mjs` 等待期内只发 1 次 | 无数据迁移；回滚即回退提交 |
| 13、16、19 导入、题库暂缺、迟到翻页 | `js/validation.js` 新 `practiceProblem()` 供前端预检与 `server/practice.mjs` 共用；云端拒绝导入时 `discard()` 恢复云端记录；访客写盘失败整份回滚；搜题练习走统一开轮确认；题库暂缺时保留轮次并提示（`quiz.orphan`）；服务端记 `roundEnded`，迟到的轮次翻页判 `stale`（`7150e78`） | `import.test.mjs` 预检同规则、访客写盘失败；`rounds.test.mjs` 唯一题缺失仍保留轮次、搜题练习先询问；`practice-ops.test.mjs` 迟到翻页、拒绝导入后恢复 | `probe.mjs` 19→3 题/草稿 1；16 轮次保留；13 预检判 `invalid`；15 迟到操作保持 `null` | 服务端 `roundEnded` 写在练习记录内，旧记录缺省视为无；回滚后旧代码忽略该字段 |
| 26–31 排行榜客户端 | `server/rankings.mjs`：开轮不再要求先点“知道了”，未确认时随结果返回说明；作答带页面版本指纹，与登记版本不符判 `version_changed`。`js/rankings.js`：登记中标志不再随轮次同步；结轮前等全部答案确认，未确认的按账号放入会话存储队列并自动重试；遵守 Retry-After；徽标分开显示个人保存与排名状态；进入榜单页、页面恢复、重新获得焦点时重读榜单；`js/store.js` 导出与导入剔除计分状态（`54adf41`，CI 修正见 0.3） | `rankings.test.mjs` R01（见 0.4）与“a page showing a newer version than the registered one never records a result”；`rankings-ui.mjs` 慢网跨设备 R04、503 交卷 3/3、429 等待、备份不补分、重进隐藏旧名单、413 显示“个人记录保存失败” | `retest-adapted.mjs` R01 1/1、R14 3/3、R11 0/0、R10 旧名不再出现；`slow.mjs` 1/1；`version.mjs` 显示“本题不计排名 · 题目已更新”，0/0；备份导入 0/0 | 无表结构变更；回滚后旧客户端仍可用（服务端多接受一个可选字段） |
| 02、29 灾备恢复 | 隐私日志每行带 `seq`，与变更同一事务递增 `metadata.privacy_seq`；备份头记 `privacySeq`；恢复时日志缺失、缺号、末行截断、落后于备份点或 `--expect-seq` 时输出 `ALERT:`、退出码 3、一条都不重放、榜单保持关闭、除站长外暂停登录与注册；`verify` 不通过（`5b9448f`） | `backup.test.mjs` “a restore without a provably complete privacy journal alerts, keeps rankings closed and holds logins”（5 种坏日志、完整日志、旧格式行） | `recovery.mjs`：full 仅剩正常者；missing 核验不通过且登录返回 503 | 无表结构变更（只增 metadata 键）。上线前做的备份没有 `privacySeq`，恢复会判 `unverifiable`：上线后须立即补做一次备份。操作见 `docs/OPERATIONS.md` §02 |

### 0.2 高优先级与其他返工

| 项 | 变更 | 测试 |
|---|---|---|
| 07 请求体预算 | `server/policy.mjs`：Omni 日历、博客 2 MiB+1 KiB，会议 1 MiB+1 KiB，其余 Omni 9 KiB（主页链接 8 KiB+1 KiB），与 `server/omni/service.mjs` 上限一致；注册与头像 32 KiB，与 `avatarBodyLimit` 一致（`1427ef0`）。未改 `server/omni` | `http.test.mjs` “route body budgets match…”经真实 HTTP 适配器：325 B、10,195 B、恰好上限均 200，超 1 B 为 413 且库内版本不变；旧版在 10,195 B 失败。`transport.mjs` 博客两次均 200 |
| 30 动态翻页 | 翻页游标 = 全局代数 + 当前排序（每人名次）的摘要。有人名次变化即 `reset`，回第一页；排序未变继续翻页；页面提示“名次已变化，已回到第一页重新读取”（`1b47358`）。`generation` 由数字改为不透明字符串，旧客户端带数字时会被重置一次 | `rankings.test.mjs` “paging restarts when a new result changes the order…”（超车、无变化、并列、跨榜）；旧版失败。`transport.mjs` 显示 `reset true` 且乙为第 1 |
| 28 判分 | 排序、匹配题格式不合法或未答完时不计分（`invalid`/`empty`），不再算错（`7db35bb`） | `rankings.test.mjs` “ordering and matching…”；旧版失败 |
| 32 脚本与 CI | `tools/measure-sync.mjs` 按页面顺序先加载 `types.js`、`validation.js`（`df822b3`）；`tools/ci.py` 默认要求浏览器流程与旧库回滚用例（缺 Playwright 或浅克隆即失败，本地快跑用 `--allow-skips`），工作流改为完整历史并安装 Playwright 1.66.0 + Chromium（`bdcf0f7`） | `node tools/measure-sync.mjs` 正常输出；全量 CI 见 0.5 |

### 0.3 全量 CI 中发现并修复的回归

`tests/ui.mjs` 在返工后暴露两处由 `54adf41` 引入的问题，已在本 PR 修复，原断言未改：

1. 排行榜在登记或空闲重试后会重绘账号页，抹掉 Omni 只显示一次的 Outlook 授权结果。现在徽标与结算提示只在答题页重绘（`rerenderQuiz`）。
2. 空闲重试即使没有新结果也保存轮次，多传一次练习记录。现在只在有新结果或新登记时保存。

### 0.4 有意改变的旧约定

- **R01（`rankings.test.mjs`）与 `rankings-ui.mjs` 第 6 步**：旧约定为未点“知道了”前不登记、不计分；新约定按任务书“默认参加不依赖用户额外确认”，未确认也计分，说明和退出入口在首题前显示，直到确认。正例：未确认答对计 1/1；反例：关闭参榜后不计（R10）。测试内有注释说明。
- **徽标文案**：旧断言固定为“个人已保存”；新约定如实显示“个人记录待同步/保存失败”。正反例在 `rankings-ui.mjs` 413 用例。
- **`/api/rankings/*` 的 `generation`**：数字 → 字符串（见 0.2）。
- **隐私日志**：只在参榜状态确实改变时写一行（旧版重复提交同一值也会写）。
- **验收脚本中按旧行为写的预期**：`retest.mjs` 交卷后固定等待改为等待 300 ms（新版交卷会等计分确认）；`imports.mjs` 的畸形备份现被预检拒绝，脚本停在确认前，这是新预期。改动只在 `/tmp` 的适配副本中，仓库未收录验收脚本。

### 0.5 测试证据（本地隔离环境，Node 24.24.0、Python 3.13、linkedom 0.18.15、Playwright 1.63 + Chromium）

- 全量 CI：`QL_TEST_DOM=… NODE_PATH=<playwright> python3 tools/ci.py --site <空目录>` 退出码 0。Node 146/146 通过、0 跳过（含旧库回滚，CI 现已不允许跳过）；Python 12/12；DOM 冒烟、排行榜 DOM 流程、浏览器桌面与 Pixel 7 流程、离线预览与 Pages 构建通过。
- 验收包复测（从仓库根目录运行，输出与报告预期逐项比较）：
  - `lost-reply.mjs`：页面与服务端均为 `second`。
  - `probe.mjs`：19 → 3 题/草稿 1；16 保留轮次；13 预检 `invalid`、云端原笔记保留；15 迟到翻页后轮次保持结束（`null`）。脚本最后一行假设旧行为会读 `round.index`，因此以退出码 1 结束，属预期。
  - `recovery.mjs`：full 重放 1 退出 1 注销，核验通过，仅剩正常者；missing 重放 0，核验不通过，登录 503。
  - `transport.mjs`：博客 325 B 与 10,195 B 均 200；翻页 `reset true`，乙第 1。
  - `retry.mjs`：Retry-After 5 秒期间只发 1 次请求。
  - `retest-adapted.mjs`：R01 未确认即 1/1；R14 首条 503 后 3/3 且结轮在全部确认之后；R11 导入与刷新后 0/0；R10 导航重进不显示已退出者并重新读榜；413 时徽标“个人记录保存失败 · 排名待确认”。
  - `version.mjs`：换版后显示“本题不计排名 · 题目已更新”，榜单 0/0；备份导入与刷新后 0/0。
  - `slow.mjs`：首端开轮延迟时第二端仍得 1/1。
  - `core-adapted.mjs`：5 门课 919 题，1,993 项检查通过。
  - `node tools/measure-sync.mjs`：正常输出（修复前在 `QL.types.ids` 处失败）。

### 0.6 遗留问题（未在本次返工完成）

- 01、03、05：需生产环境或外部服务（核对表、告警送达、CAPTCHA）。
- 02：异地备份覆盖隐私日志与研究数据、定时与保留、告警，需在托管平台配置；`--expect-seq` 需运维从原库或异地日志副本取得。
- 11 审核页配图与元信息、站长下架入口；14 中“401 直接刷新”“未保存编辑只允许原账号恢复”；22 Omni 统一版本清单；24 真机、HTTPS 测试站、读屏与弱网；25 判定来源保存；31 中英文新题型规则说明：本次未改。
- 28：个人练习中待自评的数字填空提示与计分范围说明未改；本次只改了排行榜的排序/匹配判分。
- 29：交接旧稿称“带密钥摘要”不准确。实际为固定前缀的 SHA-256 截断（`ranking-response-v1\0` + 答案 JSON，取 32 位十六进制），已在第 2 节更正；最少保留信息尚未评估。事实表容量预算与归档未做。
- 32：任务书随附 `check-quiz-core.mjs` 只加载 `store/bank/quiz`，题型模块拆分后会在 `QL.types.ids` 处失败。按“不手改复制来的测试”未改它；验收包的 `core-adapted.mjs`（仅加载顺序不同）通过。旧稿第 2 节写“`check-quiz-core.mjs` 通过”是用调整加载顺序后的副本跑的，已更正。

## 1. 版本与范围

| 项 | 内容 |
|---|---|
| 仓库 | `Hatsuyuki017/Quiz`（原名 26-Xi-quizbank） |
| 基线 | `hatsuyuki-backend` @ `bbb3e2f`；之后合并了基线新提交至 `de497d6`（共享头像收藏册、登录域名故障回退），冲突在 `server/app.mjs`、`js/validation.js`、`js/community.js`、`docs/API.md`、`tests/features.test.mjs`、`tools/verify_release.py`（分域检查与新的双主机核验并存），两边规则都保留（新密码规则 + 新头像结构；站长按 UID 查人只返回用户名、UID、头像） |
| 交付分支 | `claude/project-thread-2ng8bm`，经 PR 提交到 `hatsuyuki-backend` 待审 |
| 可复现差异 | `git diff bbb3e2f..claude/project-thread-2ng8bm`（不含本文：68 个文件，+6,566 / −221 行；新增 36 个，修改 32 个） |
| 是否部署 | **否**。`pages.yml` 只在推送 `hatsuyuki-backend` 时发布，PR 只跑测试 |
| 未动的用户工作 | `Hatsuyuki017/Quizzz`（仅作题库来源，未修改）、Omni 仓库、`server/omni/` 构建产物与复制来的 Omni 测试均未修改 |

**改动文件（按职责）**

- 后端新增：`server/migrations.mjs`、`server/rankings.mjs`、`server/policy.mjs`、`server/limits.mjs`、`server/observe.mjs`、`server/storage.mjs`
- 后端修改：`server/app.mjs`、`server/config.mjs`、`server/http.mjs`、`server/mail.mjs`、`server/main.mjs`、`server/practice.mjs`、`server/tickets.mjs`、`server/versions.mjs`
- 前端新增：`js/rankings.js`、`js/search.js`、`js/offline.js`
- 前端修改：`js/app.js`、`js/bank.js`、`js/community.js`、`js/i18n.js`、`js/quiz.js`、`js/store.js`、`js/sync.js`、`js/validation.js`、`js/views.js`、`css/app.css`、`index.html`
- 数据与构建：`banks/summary.json`、`banks/coverage.json`（由 `tools/summary.py`、`tools/coverage.py` 生成并在 CI 校验）、`tools/pages.py`、`tools/preview.mjs`、`tools/preview-browser.js`、`tools/ci.py`、`tools/verify_release.py`
- 运维与测量脚本：`tools/backup.mjs`、`tools/check_workflows.py`、`tools/measure-sync.mjs`、`tools/measure-first-screen.mjs`、`tools/make_search_eval.py`
- 测试新增：`tests/rankings.test.mjs`、`tests/rankings-ui.mjs`、`tests/browser/rankings.e2e.mjs`、`tests/policy.test.mjs`、`tests/account.test.mjs`、`tests/backup.test.mjs`、`tests/practice-ops.test.mjs`、`tests/rounds.test.mjs`、`tests/migrations.test.mjs`、`tests/budgets.test.mjs`、`tests/storage.test.mjs`、`tests/import.test.mjs`、`tests/content.test.mjs`、`tests/search.test.mjs`、`tests/observe.test.mjs`、`tests/search/queries.json`
- 旧测试修改：`tests/ui.mjs`、`tests/features.test.mjs`、`tests/service.test.mjs`、`tests/http.test.mjs`、`tests/test_release.py`（逐项说明见第 2 节末“旧断言变更”）
- 文档：`README.md`、`docs/API.md`、`docs/DEPLOYMENT.md`、`docs/OPERATIONS.md`（新）、`docs/Quiz-Agent-Prompt.md`（任务书原文）、本文

## 2. 01–32 对照表

状态取值：已实现并自测 / 部分完成 / 待环境核验 / 未完成。“测试”列中的名字是 `node --test` 或脚本输出里的测试标题。全部结果来自第 5 节命令在本地隔离环境的实际运行。

| # | 状态 | 代码路径 | 测试与实际结果 | 剩余工作 |
|---|---|---|---|---|
| 01 | 待环境核验 | `docs/OPERATIONS.md` §01（脱敏核对表模板） | 无法在隔离环境核对生产配置 | 核对表所有条目为“待核实”，需负责人填写日期与结论；未按默认值打勾 |
| 02 | 部分完成 | `tools/backup.mjs`（SQLite 在线备份 API → AES-256-GCM 加密，`BACKUP_KEY` 必须不同于 `DATA_KEY`；`restore`、`verify`），`docs/OPERATIONS.md` §02 | `backup.test.mjs`：备份、隔离恢复、关闭发信/Outlook、完整性与外键、样本解密、旧会话与验证码失效、重放备份后的删除与退出请求、核验后才重开排行榜，通过（单测 2.0 s） | 异地存放、每日定时、30 天保留、月度演练和超期告警需在托管平台配置；真实数据量下的 RPO/RTO 未测 |
| 03 | 部分完成 | `server/observe.mjs`、`server/http.mjs`（X-Request-Id、路由模板、状态、耗时、字节）、`server/app.mjs` `/api/ready`、`/api/owner/metrics`、`server/main.mjs` `ALERT_WEBHOOK` | `observe.test.mjs` 2 项通过：5xx 突增告警 15 分钟去重、磁盘与备份年龄告警、就绪检查区分数据库与存储；访问日志不含 Cookie、验证码、邮箱、查询串、正文 | 高峰期 p95 等需生产数据；告警送达负责人需配置真实 webhook 后验证 |
| 04 | 已实现并自测 | `server/limits.mjs`（命名预算、可覆盖阈值、模拟时钟）、`server/app.mjs` 各路由 `throttle`、前端 `js/community.js` 显示重试时间 | `budgets.test.mjs`：Retry-After 随时钟递减、窗口恢复、按名覆盖；429 带 Retry-After 和可显示时间；同一校园出口不锁死其他账号，通过 | 阈值需按生产真实分布分阶段调整；计数仍在进程内，重启归零（已在 OPERATIONS 写明） |
| 05 | 部分完成 | `server/mail.mjs`（冷却、按收件人/账号/来源/全站日上限、`MAIL_PAUSED`、表 `mail_budget`）、`server/tickets.mjs`（同校院系待审去重、`DIRECTORY_QUEUE_CAP`、60 天过期） | `budgets.test.mjs` 邮件预算与目录申请两项通过；找回密码匹配与不匹配统一 `{ok:true}`；未开通邮件仍可练习（`features.test.mjs` 原有用例） | 异常时的人机验证（CAPTCHA）需外部服务，未实现 |
| 06 | 部分完成 | `server/storage.mjs`（按实际存储字节计量：私有库、版本、练习、工单、Omni 文档；每人默认 64 MiB + 练习预留 16 MiB；磁盘低时暂停上传、临界时只收 ≤1 MiB 进度；507 提示导出），`/api/account/storage` | `storage.test.mjs`：小配额拒绝超额上传且不留半份数据、重算一致；配额满时进度仍可保存；磁盘紧张先停上传，通过 | 计量为实时求和而非计数表，量大后需评估耗时；Omni 写入路径在 `server/omni` 内，未接入本配额（不能手改产物）；实际盘大小待核实 |
| 07 | 已实现并自测 | `server/policy.mjs`（路由表：主机、方法、身份、归属、同源、请求体上限、限流、缓存；默认拒绝） | `policy.test.mjs` 3 项：app.mjs 每条路由均已声明（新增未声明路由 CI 失败）；游客、A、B、站长、过期会话逐路由表驱动；未声明路由与方法拒绝、对象归属，通过 | 上游 Omni 用例未改动，仍按原测试运行 |
| 08 | 已实现并自测 | `server/app.mjs`（站长仅见待审版本允许字段；作者可授予限期、可审计的原件查看，撤回即失效；迁移 v4 `audit`、`grants`）、`server/versions.mjs`、README/API 文档 | `service.test.mjs` “private, withdrawn, rejected and approved states…”（含授权与撤回）通过；`policy.test.mjs` 站长读取他人进度/笔记被拒 | 查原件时的再验证依赖作者授权流程，站长侧无单独 TOTP 强制 |
| 09 | 部分完成 | `js/validation.js`（新密码 15–128 字符、允许空格与粘贴、拒绝常见与重复口令）、`server/app.mjs`（改密、设备会话列表与撤销、登出所有设备、空闲超时 `idleMs`、敏感操作再验证） | `features.test.mjs` “new passwords need 15–128 characters…”；`account.test.mjs` 会话按设备列出/撤销/空闲过期、改密需旧密码并登出其他设备、旧密码仍可登录，通过 | 站长管理功能强制双重验证未开启（需站长先完成绑定与恢复演练，属生产操作）；到期预警 UI 未做 |
| 10 | 已实现并自测 | `server/app.mjs` 最小注册（用户名+密码，学籍资料可选但须完整）、`/api/account/export`（含摘要）、注销清理（含排行榜）、README 隐私说明 | `account.test.mjs` 最小注册与导出两项；`features.test.mjs` “4. deletion erases private data…”；`rankings.test.mjs` R13 注销无残余，通过 | 备份按周期清理需在托管平台配置 |
| 11 | 已实现并自测 | `server/app.mjs`（投稿 `version`、审核 `submitted`+`version` 必填，过期返回 409 要求重新预览）、`server/tickets.mjs` 下架申诉、`takedowns` 表、公开列表/详情/历史/缓存撤除 | `service.test.mjs`、`http.test.mjs` 审核流程；`budgets.test.mjs` 申诉仅作者、一次一件、站长裁决有审计；`rankings.test.mjs` R12 下架后从榜单排除，通过 | 无 |
| 12 | 已实现并自测 | `js/validation.js` `complexity()` 预算（段数 200、单段 4000、嵌套 40、宏 2000、禁用宏），错误格式“第 N 题 · 字段 · 原因”；内置题库与上传共用 | `content.test.mjs` 3 项：全部内置题库通过上传规则；超预算公式整体失败并定位题号字段；坏题使整库失败不静默跳过，通过 | 公开预览/正式页/离线预览三处显示一致仅由共用渲染保证，未做像素级对比 |
| 13 | 已实现并自测 | `js/store.js` `preflight()`、持久化失败提示、`js/app.js` 导入预检对话框与替换前自动导出 | `import.test.mjs` 3 项：损坏/超大/未知版本/格式错误在改动前拒绝；预览历史截断、题目增删、笔记冲突；访客存储失败提示一次并可导出，通过 | 跳转账号站前“两站进度独立”提示沿用原文案，未新增 |
| 14 | 部分完成 | `js/sync.js`（状态码分类、有上限退避 1s→60s/8 次、429 遵从 Retry-After、413/409 阻塞并保留改动、状态“已同步/同步中…/待同步/保存失败”）、`js/community.js`（错误带 status、retryAfter、requestId） | `practice-ops.test.mjs` 后三项（离线退避与重发同一 op id、429、413/409、输入合并）；`practice-ops.test.mjs` 两设备同笔记保留两份；`ui.mjs` 同步状态，通过 | 401 时仍按原逻辑 `reset()` 重载页面，未同步编辑不会被锁存待同 UID 恢复；会话到期预警与“共享设备不持久化草稿”未做 |
| 15 | 已实现并自测 | `server/practice.mjs` `/api/practice/ops`（UID+op ID 去重、基础版本、事务合并、笔记冲突保留两份、轮次位置防倒退）；`js/sync.js` 第二阶段协议；旧版全量读写与导出保留 | `practice-ops.test.mjs` 前五项；`tools/measure-sync.mjs` 实测见第 4 节（5,000 条历史下 10 题累计上传 31,060 B，远低于 1 MiB） | 原 `measure-quiz-baseline.mjs` 无法在新协议下运行（vm 无 `setTimeout`，且断言旧路由），已用 `tools/measure-sync.mjs` 以相同口径复测 |
| 16 | 已实现并自测 | `js/quiz.js`（`round.marks`、`round.bv`、`versionMark/compareMark`；续练区分排版/题干/答案/删题，保存原判分依据 `g.ca`）、`js/views.js` 变化提示 | `rounds.test.mjs` 前两项：续练区分四类变化且不重判；无版本标记的旧轮次 `round.v=1` 可续，两课同题号不串，通过；`check-quiz-core.mjs` 通过 | 无 |
| 17 | 已实现并自测 | `js/bank.js`（在线读 `banks/summary.json` 显示题量，按选课加载，配图按需 `loadFigures`）、`js/offline.js`（仅 `file:` 下加载 bundle）、`tools/pages.py`、`tools/preview.mjs` | `tools/measure-first-screen.mjs`：首屏不再请求 bundle 与配图；`ui.mjs`、`tests/preview.mjs` 离线与单文件预览通过 | 真机冷启动未测；静态资源未加内容哈希长期缓存 |
| 18 | 部分完成 | `server/app.mjs` `shared()`（公开目录、列表、详情、版本：ETag + `public, max-age=60, stale-while-revalidate=300`）；`public?limit=&cursor=` 游标分页（旧客户端仍得数组）；`js/community.js` 按页合并 | `storage.test.mjs` 第三项：分页稳定、ETag 304、旧客户端数组；`service.test.mjs` 私有接口 no-store，通过 | 审核队列分页与批量取署名未做；带哈希的静态资源长期缓存未做 |
| 19 | 已实现并自测 | `js/search.js`（本地内存索引，题号精确优先、别名、全半角、双字片段与单编辑距离；结果不含答案；切号/换题库时重建）、`js/app.js` 搜题视图 | `search.test.mjs` 3 项：`STATX 303`、多课 `TF01`、`transition matrix` 命中；中文、全角、错字、公式、空与无结果；评测集；`rankings.e2e.mjs` 键盘搜索并直接练习，通过 | 公共题搜索仍只针对已选择且可读的题库，无服务端索引（按任务书技术边界） |
| 20 | 部分完成 | `tools/coverage.py` → `banks/coverage.json`（CI 输出覆盖率与变化）、`tools/make_search_eval.py` → `tests/search/queries.json`（105 条）、难度“未标”筛选 | 覆盖率与基线一致（见第 4 节）；评测 top5 1.00、零结果 0、p95 2.21 ms（本地 Node，非手机） | **未补写任何章节、解析或来源**：没有经核对的内容来源，不杜撰；评测集标注为 `review: pending`，需人工标记可接受题键；知识点 ID 体系未建 |
| 21 | 部分完成 | 新职责以独立模块落地（policy、limits、observe、storage、migrations、rankings、search）；`server/tickets.mjs`、`server/versions.mjs` 改为 service 注入 | 全量 CI 通过，旧客户端、离线预览与 Omni 用例通过 | `app.mjs` 认证/会话/公开读取/投稿审核与 `community.js` 网络/表单/会话未拆分；预览工具的源码文本替换仍在 |
| 22 | 已实现并自测 | `server/migrations.mjs`（v1–v7，事务执行，记录版本、名称、校验和；改动已执行步骤拒绝启动） | `migrations.test.mjs` 3 项：空库到最新且重启不重复；中断整步回滚、下次补完、篡改拒绝；基线代码写的库就地升级且基线代码仍能在升级后的库上运行（回滚兼容），通过 | Omni 启动建表仍由 `server/omni` 自己执行，未纳入统一清单（不能手改产物，需在 Omni 上游改） |
| 23 | 部分完成 | `tools/verify_release.py --entries`（账号域、公共只读域、静态站分别核对版本与可用性）、`tools/check_workflows.py`（列出未固定 SHA 的 Actions，接入 CI 仅报告） | `test_release.py` entries 用例通过；`check_workflows.py` 报告 10 个未固定的 action | Actions 固定到审核过的提交需人工确认 SHA；凭据隔离与 Omni 跨仓库一致性比较未做 |
| 24 | 部分完成 | `tests/browser/rankings.e2e.mjs`（Playwright Chromium，桌面 1280×860 与 Pixel 7 仿真，应用在进程内应答，无端口无真实账号） | 桌面与移动：游客、首次提示、计分、两榜、退出、重开、搜题、无横向溢出、无页面错误，通过；截图见第 3 节 | 真实手机、HTTPS 测试环境、弱网、读屏、跨域跳转与 Omni 联动未测 |
| 25 | 已实现并自测 | `js/quiz.js` `insights()`（每知识点作答次数、近期错误、最后练习日期；至少 3 次才下结论，30 天近期，3 天间隔）、`js/views.js` 错题页知识点面板，原 30% 规则保留 | `rounds.test.mjs` 后两项：未标难度筛选；证据不足不下结论、重复提交只计一次，通过 | 仅有知识点字段的课程可用（见 20） |
| 26 | 已实现并自测 | 迁移 v2 `ranking_prefs`（无记录视为开启，明确 false 持久）、`server/rankings.mjs` settings（版本号防陈旧覆盖）、`js/rankings.js` 首次提示与开关、个人页与榜单页同一开关 | `rankings.test.mjs` R01、R02、R10；`rankings-ui.mjs` 第 4、6 步；e2e 退出与重开，通过 | 无 |
| 27 | 已实现并自测 | `server/rankings.mjs` `registerRound`（服务端建轮、绑定 UID、题单、版本、指纹、参榜版本；客户端 nonce 唯一，跨设备续用）；内置题按 catalog ID，社区题按 published 公开 ID 与版本 | R03、R04b、R05、R12，通过 | 无 |
| 28 | 已实现并自测 | `js/quiz.js` `QL.grading`（无 DOM 纯判题，网页与服务端共用）；服务端只按会话、轮次与权威题库判分 | R09、R11、R14；任务书 `check-quiz-core.mjs` 需调整加载顺序后才通过（见 0.6） | 无 |
| 29 | 已实现并自测 | 迁移 v2 `ranking_rounds`、`ranking_round_items`、`ranking_facts`（主键 `(uid, round_id, bank_id, question_id)`，只存答案摘要：固定前缀 SHA-256 截断，不带密钥（返工时更正））、`ranking_totals`；`rebuild()`/`verify()`；站长接口 `/api/owner/rankings/verify`、`rebuild` | R04、R11、R13、R15，通过；开销见第 4 节 | 归档策略未实施（当前不清理事实表） |
| 30 | 已实现并自测 | `server/rankings.mjs` `meetsThreshold`（BigInt `10C ≥ 7N`）、`moreAccurate`（交叉相乘比较）、`rank()`（1、2、2、4），先过滤再排名再分页，本人全局名次 | 固定样本、R06、R07、R08，通过 | 无 |
| 31 | 已实现并自测 | `js/rankings.js`、`js/views.js`、`js/app.js`（课程卡与结算页入口、独立页面、两榜切换、题库选择、分页、我的名次、规则、开关、未上榜原因分五类）；接口 `private, no-store` | `rankings-ui.mjs`（游客/Pages/离线、已参榜、计分、退出、未达门槛、首次提示、登出清理）；e2e 桌面与移动，通过 | 无 |
| 32 | 已实现并自测 | 上述测试全部接入 `tools/ci.py`；本文 | 全量 CI 通过（第 4 节） | 待独立验收 |

**合并时发现并修复的问题**　账号页参榜面板在设置读取失败时会反复重绘并重新请求（离线预览中无此接口时死循环）。现在只请求一次，失败显示“参榜设置暂时无法读取”，由 `tests/preview.mjs` 覆盖。

**旧断言变更（行为有意改变，均有新正反例）**

- `tests/ui.mjs` 同步段：旧约定为离线时弹出提示、409 时整份覆盖；新约定为按 op 增量同步、状态栏显示“待同步/保存失败”、冲突保留两份。新正反例在 `practice-ops.test.mjs`。离线期间“未保存”断言改为与前值比较。
- `tests/features.test.mjs`、`tests/ui.mjs`：设置 `mailLimits` 的 `cooldownMs: 0`，以便原有验证码时效与撤销断言继续执行；冷却本身由 `budgets.test.mjs` 覆盖。
- `tests/service.test.mjs` cache-control：旧约定一律 `no-store`；新约定为公开只读接口 `public` + ETag，其余仍 `no-store`，两侧都有断言。
- `tests/ui.mjs`、`tests/rankings-ui.mjs`：linkedom 没有 `document.write`，加了最小垫片以执行 `js/offline.js`。
- 新密码规则从 8–20 位字母+数字改为 15–128 字符；旧密码仍可登录（`features.test.mjs` 旧库用例与 `account.test.mjs`）。

## 3. 排行榜证据

### 固定样本的创建与清理

`tests/rankings.test.mjs` 的 `setup()` 在 `os.tmpdir()` 下建临时目录和 SQLite 文件，随机 `DATA_KEY`，虚构 `APP_ORIGIN=https://rank.test`，测试结束 `rmSync` 删除。步骤：

1. 激活虚构站长“站长”；注册“出题人”。
2. 出题人上传两份 5 题题库（判断、单选、多选、两道填空），投稿；站长按预览版本审核通过，得公开 ID A、B。
3. 注册学员甲至学员己，各自确认首次提示。
4. 每次作答都走真实接口：`POST /api/rankings/rounds` 建新轮（允许新轮重做同题）→ `POST /api/rankings/answers` 提交答案，由服务端判分。
5. 学员戊作答 10/10 后 `POST /api/rankings/settings {enabled:false}`。学员己不作答。

期望值在测试源码中手写自任务书表格，不由被测排序函数生成。

### 三份榜单实际输出（`node --test tests/rankings.test.mjs` 的诊断行）

| 榜 | 实际 `[名次, 用户名, 答对, 有效次数, 正确率]` |
|---|---|
| A 正确率 | `[1,学员甲,1,1,100.00%]` `[2,学员乙,4,5,80.00%]` `[2,学员丁,8,10,80.00%]` `[4,学员丙,6,10,60.00%]` |
| B 正确率 | `[1,学员丁,2,2,100.00%]` `[2,学员乙,5,7,71.43%]` `[3,学员甲,6,9,66.67%]` |
| 全站刷题量 | `[1,学员乙,9,12,75.00%]` `[1,学员丁,10,12,83.33%]` `[3,学员甲,7,10,70.00%]` |

丙、戊、己不在数量榜，人数统计为 3；戊不在任何榜；己无名次且无 NaN/Infinity。与任务书 §8 一致。

### R01–R16 逐项记录

命令：`node --test tests/rankings.test.mjs`（17 项，全部通过，约 26 s）。R16 命令：`NODE_PATH=<playwright 所在 node_modules> node tests/browser/rankings.e2e.mjs [截图目录]`。

| 编号 | 测试名 | 结果 |
|---|---|---|
| R01 | R01 default participation, migrated accounts and explicit opt-out survive restart and re-login | 通过 |
| R02 | R02 guests, the public API host and static assets never expose rankings | 通过 |
| R03 | R03 the same question id in two banks is scored separately in one mixed round | 通过（1/1、0/1，总 1/2 不入数量榜） |
| R04 | R04 concurrent duplicates, lost responses and different request IDs count once；R04b one server round per client nonce, shared across devices and retries | 通过 |
| R05 | R05 redoing the same question in new rounds counts each time and moves the threshold | 通过（7/11 → 8/12 → 10/14，A 4/5） |
| R06 | R06 threshold boundaries use exact arithmetic | 通过（69,999/100,000 显示 70.00% 但不合格；大数纯函数边界） |
| R07 | R07 overall accuracy is weighted by attempts… | 通过（70% 与 60%） |
| R08 | R08 ties share a rank across pages and the next rank is skipped | 通过（每页 1 条） |
| R09 | R09 server grading: false, unordered and partial multiple choice, fractions, self-assessment, skips | 通过 |
| R10 | R10 leaving the rankings hides results at once; late and absent-period answers never count | 通过 |
| R11 | R11 personal statistics, clearing, backups, legacy snapshots and the 5,000 cap leave rankings untouched | 通过 |
| R12 | R12 only built-in and approved public banks count; versions and takedowns are respected | 通过 |
| R13 | R13 restart, switching accounts, expired sessions and account deletion | 通过 |
| R14 | R14 pauses, rollbacks and rate limits are reported separately and never double count | 通过 |
| R15 | R15 rebuilding totals from facts is exact; legacy history never grants results；另 `backup.test.mjs` 恢复时重放退出与注销、核验前不开放榜单 | 通过 |
| R16 | `tests/browser/rankings.e2e.mjs`：desktop / mobile “guest, notice, scoring, boards, opt-out, re-join and search passed” | 通过（Chromium 仿真 Pixel 7，非真机） |

### 两账号验证

- 服务端：R10、R13 用两个会话交替读写，关闭参榜后另一账号下一次读取即看不到该用户，人数同步减少；切号后旧 Cookie 读不到新账号数据。
- DOM：`node tests/rankings-ui.mjs` 第 4 步，一个账号在页面上退出，另一个账号重新读取不再出现；第 7 步登出后榜单视图清空。
- 浏览器：e2e 中两个预置账号（学员乙、超长用户名）与当前登录账号同时出现在榜上。

### 截图（脱敏，虚构账号）

由 `rankings.e2e.mjs` 生成，存于项目文件 `quiz-agent/screenshots/`，未提交仓库：`{desktop,mobile}-{guest,quiz,accuracy,volume,opted-out,search}.jpg`。复现：运行 R16 命令并传入截图目录。

### 去重、版本、退出与注销

- **去重**：`ranking_facts` 主键 `(uid, round_id, bank_id, question_id)`；同轮同题只入账一次，重试返回首次结果，不同答案不覆盖。计分、去重、参榜版本复核、汇总更新在同一事务。轮次由服务端按 `(uid, nonce)` 唯一创建，跨设备续用。
- **版本**：轮次登记时固定题目版本与内容指纹；按当时版本核分，新版不重判；版本无法还原的题只计私人练习；下架题库停止计分和展示并重新判断 70% 门槛。
- **退出**：`ranking_prefs.enabled=0` 后所有榜单、名次、人数即时剔除，`ranking_generation` 递增使旧分页游标失效；关闭期间及迟到请求不入账，重开只恢复原有事实。
- **注销**：外键级联删除偏好、轮次、事实、汇总；递增 generation；隐私日志记录 `account-deleted` 供备份恢复时重放。

## 4. 测量与恢复

环境：Linux 容器，Node v24.24.0，Python 3.13.18（任务书基线 3.12，未单独用 3.12 运行），linkedom 0.18.15，Playwright 自带 Chromium。

### 测试结果

| | 基线 bbb3e2f | 当前 |
|---|---|---|
| `tools/ci.py` 全量 | 通过 | 通过，约 55 s |
| Python unittest | 9 | 10 |
| `node --test tests/*.test.mjs` | 46 通过 | 105 通过，0 失败；合并基线新提交（至 de497d6，含头像收藏册与登录域名回退）后 112 通过，0 失败 |
| DOM 冒烟 `tests/ui.mjs` | 通过 | 通过 |
| `tests/rankings-ui.mjs` | — | 通过 |
| 离线预览 | 通过 | 通过（合并后 23,619,458 B） |
| `check-quiz-core.mjs` | 通过 | 通过（5 门课，1,993 项检查） |
| `measure-quiz-baseline.mjs` | 可运行 | 不再适用（见 15），以 `tools/measure-sync.mjs` 同口径复测 |

### 10 题上传量（`node tools/measure-sync.mjs`，真实服务端、逐步等待保存，JSON 字节）

| 场景 | 基线 | 当前 |
|---|---:|---:|
| 空历史，10 题 21 次写入 | 37,316 B | 31,050 B |
| 5,000 条历史，10 题 | 14,837,954 B | 31,060 B |
| 其中排行榜请求 | — | 1,178 B |

当前所有写入走 `/api/practice/ops`（两场景合计 42 次）；体积不再随历史增长。

### 首屏资源（`node tools/measure-first-screen.mjs`，游客到第一题可答，本地服务）

| | 基线 | 当前 |
|---|---:|---:|
| 请求数 | 32 | 35 |
| 传输字节 | 7,598,659 | 6,287,742 |
| 题库相关 | `bundle.js` 1,501,949 + 2 个配图文件 | `catalog.json` 1,280 + `summary.json` 897 + `mao.json` 113,350 |
| 是否请求 bundle / 配图 | 是 / 2 | 否 / 0 |
| 到第一题（桌面/手机仿真） | 337 / 275 ms | 335 / 286 ms |

本地无网络延迟，时间差异不显著；剩余字节主要是字体。真机冷启动未测。

### 搜题质量

`node --test tests/search.test.mjs`：105 条查询，前五命中率 1.00，零结果率 0，p95 2.21 ms（本地 Node）。查询由 `tools/make_search_eval.py` 从题目原文截取生成，**尚未人工复核**，数值偏乐观。

### 元数据覆盖率（`python3 tools/coverage.py`，与基线相同，未新增内容）

mao 245 题、xi 142 题无元数据；statx303 232 题均有主题与解析、86 题有标签；ao 150 题主题/难度/解析齐全；stat3006 150 题有难度与解析。合计：主题 382、标签 86、难度 300、解析 532、全无 387。

### 数据库与排行榜开销（一次性脚本，临时库）

- 经 HTTP 接口 200 次“建轮+提交”：每个请求平均 0.79 ms。
- 直接写入 2,000 个虚构账号、200,000 条计分事实：库文件（含 WAL、索引）每条约 126 B。
- 从事实全量重建汇总（200,000 条）：74 ms。
- 2,000 名参榜者时，数量榜 20 条一页：中位 2.8 ms、p95 3.0 ms；单库正确率榜：中位 1.8 ms、p95 5.6 ms。

### 迁移步骤（本地）

1. 停写或维护窗口，按 `docs/OPERATIONS.md` §02 先做加密备份：`BACKUP_KEY=… DATA_KEY=… node tools/backup.mjs backup --data <DATA_DIR> --out <备份目录>`。
2. 启动新版服务，`server/migrations.mjs` 在单个事务内逐步应用 v2–v7，并写入版本、名称、校验和；任一步失败整步回滚，下次启动续做。
3. `GET /api/ready` 确认数据库与存储状态；站长 `GET /api/owner/rankings/verify` 应返回 `consistent: true`。

### 回滚条件与办法

- 触发：迁移失败无法续做、核分错误、数据不一致、5xx 告警持续。
- v2–v7 只新增表、列和索引；`migrations.test.mjs` 证明基线代码能在升级后的库上运行，可直接回退代码而不丢新进度。
- 无法安全回退时：先停写（`RANKINGS_PAUSED=1`、`MAIL_PAUSED=1`），保留新库，再按已演练流程从备份恢复到隔离目录核验后切换。

### 恢复演练

`node --test tests/backup.test.mjs`：建库 → 加密备份 → 恢复到隔离目录（关闭发信与 Outlook）→ `integrity_check`、外键、样本解密、登录、私有库、练习 → 旧会话与验证码失效 → 重放备份后的退出与注销 → 核验通过才重开排行榜。测试库耗时约 2 s；生产规模用时未测。

### 停用开关

| 环境变量 | 作用 |
|---|---|
| `RANKINGS_PAUSED=1` | 排行榜接口返回 503，练习与个人进度不受影响 |
| `MAIL_PAUSED=1`（或 metadata `mail_paused`） | 暂停所有发信 |
| `QL_MAIL` | 邮件冷却与各级上限 |
| `DIRECTORY_QUEUE_CAP` | 院校补录待审上限 |
| `QL_USER_QUOTA_MB` | 每人存储配额 |
| `ALERT_WEBHOOK` | 告警推送地址（未设置则只写日志） |

搜题仅在前端运行，无服务端依赖；在站点配置中设 `QL_CONFIG.search = false` 即隐藏入口与视图。

### 生产环境待核验项

01 全部核对项；备份异地存放、定时与告警；告警送达；真实限流分布与阈值；实际盘大小与用量；Actions SHA 固定；真机与 HTTPS 环境浏览器检查；CAPTCHA；站长强制双重验证。

## 5. 独立复验入口

依赖：Node.js 24（实测 v24.24.0），Python 3.12+（实测 3.13.18），npm 可用时安装 linkedom 0.18.15；浏览器流程另需 Playwright 与 Chromium。不需要任何生产密钥或真实账号。

```sh
git checkout claude/project-thread-2ng8bm   # 或在 PR 合并前的检出
# 1. 任务书随附脚本（放在仓库上一级目录）
node ../check-quiz-core.mjs .              # 加载顺序过旧会失败，见 0.6；验收包 core-adapted.mjs 可用
node tools/measure-sync.mjs                 # 取代 measure-quiz-baseline.mjs，同口径
# 2. 全量 CI（含全部新增 *.test.mjs、DOM、预览、Pages 构建）
tmp_dir=$(mktemp -d)
npm install --prefix "$tmp_dir" --ignore-scripts --no-audit --no-fund linkedom@0.18.15
QL_TEST_DOM="$tmp_dir/node_modules/linkedom/worker.js" python3 tools/ci.py --site "$tmp_dir/site"
# 3. 单独运行
node --test tests/rankings.test.mjs         # 固定样本 + R01–R15，输出三张榜
node --test tests/migrations.test.mjs tests/backup.test.mjs tests/recheck.test.mjs
QL_TEST_DOM="$tmp_dir/node_modules/linkedom/worker.js" node tests/recheck-ui.mjs   # 第二轮复验回归
QL_TEST_DOM="$tmp_dir/node_modules/linkedom/worker.js" node tests/rankings-ui.mjs
node tests/browser/rankings.e2e.mjs "$tmp_dir/shots"   # R16，需 Playwright
node tools/measure-first-screen.mjs                    # 需 Playwright
```

- 临时数据：全部在 `os.tmpdir()` 下的 `ql-*` 目录或 `:memory:`，测试结束自动删除。
- `migrations.test.mjs` 的基线回滚用例需要完整 git 历史（含 `bbb3e2f`）；`tools/ci.py` 默认要求它和浏览器流程都运行，缺条件即失败，本地快跑可加 `--allow-skips`。
- 未满足的前置条件：生产配置访问、真机、HTTPS 测试域、外部告警与 CAPTCHA 服务、人工复核的搜题评测与课程元数据。

**状态：待独立验收。**

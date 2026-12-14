# Quiz-Agent-Handoff · 32 项任务与双排行榜

**交付状态：待独立验收。** 本文是开发方自测记录，不代表最终验收通过。未部署到任何生产环境，未推送 `hatsuyuki-backend`，未创建外部资源、未改线上配置、未轮换密钥、未运行生产迁移。全部测试使用临时数据库、虚构账号、模拟邮件与模拟 Outlook。

任务书原文保留在 [docs/Quiz-Agent-Prompt.md](Quiz-Agent-Prompt.md)，作为独立验收依据。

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
| 28 | 已实现并自测 | `js/quiz.js` `QL.grading`（无 DOM 纯判题，网页与服务端共用）；服务端只按会话、轮次与权威题库判分 | R09、R11、R14；`check-quiz-core.mjs` 原判题回归通过 | 无 |
| 29 | 已实现并自测 | 迁移 v2 `ranking_rounds`、`ranking_round_items`、`ranking_facts`（主键 `(uid, round_id, bank_id, question_id)`，只存答案的带密钥摘要）、`ranking_totals`；`rebuild()`/`verify()`；站长接口 `/api/owner/rankings/verify`、`rebuild` | R04、R11、R13、R15，通过；开销见第 4 节 | 归档策略未实施（当前不清理事实表） |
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
node ../check-quiz-core.mjs .
node tools/measure-sync.mjs                 # 取代 measure-quiz-baseline.mjs，同口径
# 2. 全量 CI（含全部新增 *.test.mjs、DOM、预览、Pages 构建）
tmp_dir=$(mktemp -d)
npm install --prefix "$tmp_dir" --ignore-scripts --no-audit --no-fund linkedom@0.18.15
QL_TEST_DOM="$tmp_dir/node_modules/linkedom/worker.js" python3 tools/ci.py --site "$tmp_dir/site"
# 3. 单独运行
node --test tests/rankings.test.mjs         # 固定样本 + R01–R15，输出三张榜
node --test tests/migrations.test.mjs tests/backup.test.mjs
QL_TEST_DOM="$tmp_dir/node_modules/linkedom/worker.js" node tests/rankings-ui.mjs
node tests/browser/rankings.e2e.mjs "$tmp_dir/shots"   # R16，需 Playwright
node tools/measure-first-screen.mjs                    # 需 Playwright
```

- 临时数据：全部在 `os.tmpdir()` 下的 `ql-*` 目录或 `:memory:`，测试结束自动删除。
- `migrations.test.mjs` 的基线回滚用例需要完整 git 历史（含 `bbb3e2f`）；浅克隆时该用例跳过并注明。
- 未满足的前置条件：生产配置访问、真机、HTTPS 测试域、外部告警与 CAPTCHA 服务、人工复核的搜题评测与课程元数据。

**状态：待独立验收。**

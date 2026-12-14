# JSON 题库接口

在账号站使用相对路径。响应均为 JSON，失败时有 `error` 文本。读请求用 GET，写请求用 POST 并带账号站的 `Origin`。向服务发送对象时设置 `Content-Type: application/json`。普通用户可以直接用个人主页完成操作。登录后前端为私有请求附上 `X-Quiz-Uid`，值为登录时的完整九位 UID。若浏览器已切换账号，服务会拒绝旧页面的请求。权限始终通过服务端会话判断。

## 课程分类

所有题库都要填写 `course.code` 和 `course.title`。用 `course.scope` 区分学校课程与通用题库。

**学校课程**可省略 `scope`，或填 `"school"`。从 `GET /api/directory` 的 `schools` 中选择学校，并填写开设学期。

```json
{"course":{"institution":"中国海洋大学","title":"习近平新时代中国特色社会主义思想概论","code":"习概","term":"2026-spring"}}
```

`term` 采用四位年份和学期代码。春夏秋冬分别用 `spring`、`summer`、`autumn`、`winter`，第一至第三学期用 `s1`、`s2`、`s3`。学校课程不填 `year`。

**通用题库**适合考研真题等不对应具体学校的资料。填写 `"scope":"general"`，省略 `institution` 和 `term`，也可将这两项设为空字符串。可选的考试年份 `year` 必须是 1000 至 9999 之间的整数。

```json
{"course":{"scope":"general","title":"考研数学真题","code":"MATH","year":2026}}
```

私有列表、待审队列与公开列表中，学校课程用 `school`、`title`、`term` 标识，通用题库用 `scope`、`title` 和可选的 `year` 标识。通用题库在首页选择“通用题库”后可按年份筛选。静态目录的对应条目也须写入 `scope` 和题库已填写的 `year`。

已分类的题库不能通过修订切换范围、名称、学校、学期或考试年份，变更这些字段请另建题库。旧题库可照常读取，未分类的私有题库可在个人主页补全学校信息或选择通用题库，保存为私有新版。旧公共版本保留原有信息。

兼容 Quizzz 的 `quiz-ledger/bank@1` 原文件。仅当文件未提供 `course.term` 且题库 ID、开课学校、课程代码及全名均与内置目录相符时，才从目录补全学期。三份阿德莱德大学原文件对应 `2026-s2`。已填写的学期优先，格式错误的值会被拒绝。其他文件仍需补齐字段后保存。

## 上传示例

已在账号站登录后，可在同源网页代码中调用下列函数。参数是用户选择的 `File`。浏览器自动附带 HttpOnly 会话，前端无需处理令牌或密码。**请求体是题库 JSON 本身**，不要用 FormData 包装。创建成功返回 HTTP 201 和独立的私有题库 ID。

```js
async function uploadBank(file) {
  const response = await fetch('/api/banks', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: file
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}
```

私有题库编号由服务生成，上传同名题库不会覆盖别人或自己的内容。文件使用 UTF-8，最大 2 MiB，每份 1–500 个章节、1–3,000 道题，每个账号最多 50 份。限额由服务端执行。单次上传只要有一道题结构不合格，整份拒收。服务校验标识、题型、章节引用、选项、答案和填空数等，无法验证题目事实或版权。

## 路由

| 方法与路径 | 访问者与作用 |
|---|---|
| `GET /api/public`、`GET /api/public/{publicId}` | 公开目录与题库允许跨域读取。目录含课程名 `title`、代码 `code`、`author`（匿名为 `null`）、可选 `school`、版本及题量。不带参数时返回完整数组（兼容旧客户端）；带 `limit`（1–100）时返回 `{items,next}`，按发布时间倒序、ID 升序，`next` 作为下一页 `cursor`。公开读取、目录和公共历史带 `ETag` 与 `Cache-Control: public, max-age=60`，可用 `If-None-Match` 得到 304；发布、下架或署名变化会改变 ETag。已下架题库从列表、详情、历史中撤除。内置题库由静态文件提供，`banks/summary.json` 给出题量与配图数，在线页面按需加载题库和配图。 |
| `GET /api/directory` | 注册及激活目录。`schoolRegions` 按索引对应 `schools`，海外选项用两位地区码，原有及后续申请的条目用空串。`departments`、`schoolMajors` 按校提供候选，`common` 和 `majors` 包含通用选项。`international` 指明英文通用子集及许可信息。`aliases` 仅用于显示和搜索。提交时使用目录值和 `grades` 中的年级。 |
| `POST /api/register` | 提交 `username`、`password`、`school`、`department`、`major`、`grade`，可选 `email`、`avatar` 和 `avatarFavorites`。新密码须为 15–128 个字符（按 Unicode 字符计），允许空格和任意符号，拒绝常见或过于简单的组合；旧密码仍可登录。学校、院系、专业和年级可全部留空（最小注册），填写时四项须同时来自目录。`grade` 使用目录中的入学年份字符串，例如 `2025级`。注册成功后自动登录。 |
| `POST /api/activate` | 仅首次激活站长。密码和可选头像规则同注册。另加 `activation`，由服务器校验一次性激活码。 |
| `POST /api/login`、`POST /api/logout` | 登录提交 `username` 和 `password`，仅当密码已核对且站长启用了双重验证时，缺少验证码的请求返回 HTTP 403 和 `mfaRequired: true`，此时尚未创建会话。前端再显示动态码或备用码输入框，提交原凭据及字符串 `otp`。退出提交空对象，服务端撤销当前会话。 |
| `GET /api/me` | 仅当前会话的资料，含 `avatar`、`avatarFavorites` 和 `avatarRevision`。旧密码仍可登录。访客返回 `{"user":null}`。 |
| `POST /api/account/avatar` | 登录后提交完整搭配和读到的版本号，例如 `{"avatar":{"id":3,"bg":15,"rim":11,"tone":2},"avatarRevision":0}`。可带 `avatarFavorites` 替换收藏，省略则保留，传 `[]` 清空。返回生效的搭配、收藏和递增的版本号。版本过期返回 409，须先重新读取。 |
| `GET /api/banks` | 本人的题库摘要和审核状态。 |
| `POST /api/banks` | 上传私有 JSON，初始状态为 `private`。 |
| `GET /api/banks/{id}` | 仅本人可读的原始 JSON 对象。站长须经作者授权（见 `grant`）才能读取原件，每次读取记入审计。 |
| `GET /api/banks/{id}/preview` | 本人可读；站长仅在稿件待审期间可读公开字段预览。撤回后预览授权消失。发布时会换成新的随机公共 ID。 |
| `POST /api/banks/{id}/grant` | 本人授权站长在 `days`（1、3 或 7）天内读取原件，`days:0` 撤销。撤回投稿同时撤销。 |
| `GET /api/owner/original/{id}` | 站长在有效授权内读取原件，写入审计日志。 |
| `POST /api/banks/{id}/submit` | 本人提交如 `{"version":1,"signed":false,"school":"中国海洋大学"}`，状态从 `private` 变为 `pending`。`version` 必填，与当前私有版本不符返回 409。 |
| `POST /api/banks/{id}/withdraw` | 本人撤回待审稿，恢复为 `private`。 |
| `POST /api/banks/{id}/remove` | 本人删除私有原件，待审稿同时消失。已发布的独立公共副本继续保留。 |
| `GET /api/owner/queue` | 仅站长可查看的待审队列。 |
| `POST /api/owner/review/{id}` | 仅站长可提交 `{"decision":"approved","feedback":"","submitted":…,"version":…}`。`submitted` 与 `version` 必填，须与队列一致：缺少返回 400，稿件已撤回再投或版本已变返回 409，请重新预览。审核和发布在同一数据库事务内完成，并写入审计。 |
| `GET /api/owner/users/{九位UID}` | 仅站长可以按完整 UID 查询用户名、UID 和头像，不返回学籍、联系信息、密码或会话。查询记入审计。 |
| `POST /api/owner/public/{publicId}/takedown`、`/restore` | 站长下架（须填 `reason`）或恢复公开题库。下架后停止排行榜计分与展示，并写入审计。 |
| `GET /api/owner/audit` | 站长查看最近 200 条审计记录（授权读取、审核、下架、申诉、查询）。 |
| `GET /api/owner/metrics` | 站长查看按路由组的请求数、p50/p95、状态码分布、事件循环延迟、内存、数据库与 WAL 大小、剩余空间、备份年龄、限流命中、存储总量、迁移版本，以及用于灾备恢复锚定的 `privacySeq`（隐私日志最新编号）与 `issuedUid`（已发出的最高账号编号）。 |

投稿时建议传入预览时的 `version`。学校课程须明确提交与开课学校完全一致的 `school`，公开副本保留开课学校、课程名称和开设学期。通用题库可提交 `{"version":1,"signed":false}`，公开副本保留通用分类、题库名称和已填写的考试年份，不附带学校。用户资料中的学校不会自动公开。只有 `signed:true` 才会公开用户名。原始 `meta`、导言区及其他未声明字段不会公开。请核对题目、解析、图形和更新说明。撤回及删除可提交 `{}`。

## 版本与更新

| 方法与路径 | 说明 |
|---|---|
| `POST /api/banks/{id}/versions` | 本人提交 `{base,bank,note}`。`base` 是现有私有版本号，`bank` 是完整 JSON 对象，`note` 是 1–300 字的更新说明。成功返回 201 和新 `version`，状态回到 `private`。 |
| `GET /api/banks/{id}/versions` | 本人查看私有历史（站长仅在待审期间可看），按版号倒序返回 `number`、`created`、`note`。路径追加 `/{number}` 可获取该版原件。 |
| `GET /api/public/{publicId}/versions` | 匿名读取通过审核的公共历史。追加 `/{number}` 可获取该版公开 JSON。 |

每份题库最多 30 个私有版本。沿用原文件的题库 `id`，原题号不能在相邻版本间变更题型。待审期间无法上传新版。私有和公共版本分别编号，退回的版本不会出现在公共历史中。保留原件再更新，审核通过后沿用同一公共 ID。删除原件会一并删除私有历史，保留已公开副本和历史。

## 账户与安全

| POST 路径 | 参数与行为 |
|---|---|
| `/api/email/request` | 登录后提交 `email`、当前 `password`。已启用双重验证的站长另传 `otp`。换绑在验证成功后生效。 |
| `/api/email/confirm` | 登录后传 `code`，成功后返回已验证的邮箱，撤销之前的密码重置码。 |
| `/api/reset/request` | 无须登录。传 `username` 和 `email`，仅向匹配的已验证邮箱发信。正常受理统一返回 `{"ok":true}`。 |
| `/api/reset/confirm` | 传 `code` 和新 `password`（与注册规则相同）。成功后撤销该用户全部会话与邮件验证码，站长双重验证继续有效。 |
| `/api/owner/mfa/begin` | 站长传当前 `password`，返回 Base32 格式的 `secret`。10 分钟内在验证器中绑定。 |
| `/api/owner/mfa/enable` | 站长传 6 位字符串 `otp`，启用 TOTP，返回 8 枚仅显示一次的 `codes`。 |
| `/api/owner/mfa/disable` | 站长传 `password` 和动态码或一次性备用码 `otp`。启用与关闭都会撤销其他站长会话。 |
| `/api/account/password` | 登录后传当前 `password`、新密码 `next`（站长另传 `otp`）。成功后撤销其他设备的会话和未用的重置码。 |
| `GET /api/account/sessions`、`POST /api/account/sessions/revoke` | 查看本人设备会话（设备标签、创建与最近活动时间、当前设备标记）。撤销传 `{handle}`、`{scope:"others"}` 或 `{scope:"all"}`。服务端空闲 4 小时的会话失效。 |
| `GET /api/account/export` | 导出本人可携带数据：资料（不含站长与双重验证字段）、私有原件与版本列表、署名、题目模板、练习、工单、排行榜设置与汇总，附 SHA-256 校验值。 |
| `GET /api/account/storage` | 本人已用存储字节（题库、版本、题目模板、练习、工单、Omni）及配额。 |
| `/api/account/delete` | 普通用户传当前 `password` 和 `confirm:"DELETE"`。注销并清除私有题库和历史、题目模板、练习进度与草稿、其他私人数据、署名和会话。公共版本及学校标签保留，UID 不复用。 |

邮箱验证码 15 分钟内可用一次。同一用户同一用途只保留最新验证码。未配置发件服务时，申请发信和找回密码返回 503。所有验证与重置邮件共用一份预算：同一收件地址 60 秒冷却，并按收件地址、账号、来源和全站设每日上限（`QL_MAIL` 可调，`MAIL_PAUSED=1` 或元数据 `mail_paused='1'` 可暂停发信）。登录状态下被冷却或超额时返回 429 和 `retryAfter`，暂停时返回 503；找回密码无论是否匹配、是否超额，都统一返回 `{"ok":true}`。

## 练习同步

`GET /api/practice` 仅返回当前用户记录。首次为 `{"revision":0,"data":null}`（存在过整份替换时顶层附 `replacedRev`，不进入 `data` 内部）。写入用 `POST /api/practice`，提交完整快照，最多 8 MiB。成功后以返回的 `revision` 进行下一次写入。

```json
{
  "uid": "000000002",
  "revision": 0,
  "data": {"stats": {}, "history": [], "notes": {}, "daily": {}, "round": null}
}
```

`data` 对应练习备份的数据部分，排除 `prefs`。历史最多 5,000 条。`uid` 必须与当前会话一致，版本落后返回 409。请保留本页副本，再由用户决定读取新记录或用本页覆盖，禁止遇到版本冲突就强制重试。整份写入仅用于导入备份和清空记录。

导入带题目模板的备份时，模板随整份写入一起提交：请求体加 `"templates":{"revision":<模板当前版本>,"data":[…]}`。练习与模板在同一事务里保存，两者都成功才返回 `{revision,updated,templatesRevision}`；任一半被拒（模板格式错误 400 并带 `part:"templates"`、模板版本落后 409、超出容量 413/507）则两者都不改。整份写入中账号未持有的轮次（开始时间与轮次标识都与已存轮次不同）一律标记为个人练习（`rk.off`、`rk.imported`），不参与排行榜。可选字段：`unscored`（为旧版题目写的作答，原样保存、不判分，≤200 条、每条 ≤4,000 字）、`rankPending`（待计分答案，≤100 轮、≤160 KB）、`rankAck`（本页已确认的 `"nonce 题目键"`，≤500 条）；超出待计分容量时响应带 `rankFull:true`，已存的轮次保留，新轮次只留在页面。

日常练习使用增量接口 `POST /api/practice/ops`，请求体最多 1 MiB、每次最多 200 个操作：

```json
{"uid":"000000002","revision":3,"ops":[
  {"id":"k3x9-lq2m-1","t":1797206400000,"type":"answer","entry":{"t":1797206400000,"k":"mao:q1","c":"mao","id":"q1","ty":"single_choice","ua":"A","ca":"A","ok":true},"picks":["A"],"day":"2026-12-14"},
  {"id":"k3x9-lq2m-2","t":1797206401000,"type":"note","k":"mao:q1","text":"新笔记","prev":"旧笔记"},
  {"id":"k3x9-lq2m-3","t":1797206402000,"type":"round","round":null},
  {"id":"k3x9-lq2m-4","t":1797206403000,"type":"clear-history"}
]}
```

服务端以 UID 和操作 `id` 去重（保留 8 天，超过 7 天的操作返回 `expired`，不会补记），在同一事务内合并并返回 `{revision,results,merged}`（若存在早于整份替换的操作则另附 `replaced:true`，前端在成功回读并采纳新状态前阻断旧轮次翻页回写并提示待恢复/冲突）。`results` 对每个操作给出 `applied`、`duplicate`、`merged`、`stale`、`expired`，或 `full`（`rank-pending` 超出代存容量）。每个操作可带 `base`：页面做出这项修改时的已采纳版本；服务端按 `min(base, revision)` 判断它是否早于另一页面的整份替换，所以排队后才发出的旧修改不会因为请求带了新版本而生效。其他操作类型：`unscored`（`entry:{t,k,ua}`，旧版作答）、`rank-pending`（`list` 按轮次和题目合并，未完成服务端登记的条目可带原始固定题单 `it`，`ack` 为已确认的 `"nonce 题目键"`，旧页面的 `drop` 仍按轮次删除）。`revision` 只是客户端看到的基础版本，不同也会合并，`merged:true` 时页面应重新读取，且普通增量合并不会在作答中替换用户当前进行的独立轮次。冲突规则：同一笔记若另一设备已改动（`prev` 不符），两份文字都保留并以分隔线连接；同一活动轮次的 `answers` 与 `rk`（已确认结果与待交队列）按题并集合并、互不覆盖，翻页位置与未答草稿按较新操作时间单独合并。格式错误的批次整体回滚。旧客户端的整份写入与新接口互不覆盖。

客户端同一页面只保留一个在途请求：断网与 5xx 按 1、2、4…最长 60 秒退避，最多 8 次；429 按 `Retry-After` 等待；413 提示导出或清理；409（仅整份写入）提示先导出再选择保留哪份；状态分为“已同步”“同步中”“待同步”“保存失败”。存储超出配额返回 507，练习另有 16 MiB 预留。

练习中的 `round.drafts` 按 `题库ID:题号` 存储尚未提交的输入。例如 `{"math:q1":["B"],"math:q2":["1/2",""]}` 表示第一题选了 B，第二题只填了第一空。每条草稿都是字符串数组，至少一个元素有非空内容，键必须在 `round.items` 内，不能同时出现在 `round.answers`。旧快照省略 `drafts` 时按空对象恢复。切题会保留草稿，提交前不计入历史或正确率。

已提交的回答进入 `round.answers`。每项保留 `picks`，文字输入可存放在 `inputs`，`ok` 为布尔值或等待自评时的 `null`，可选 `score` 为 0 到 1 的分数或 `null`。布尔值 `round.reviewing` 用于恢复交卷后等待自评的状态。

## 题目模板同步

`GET /api/question-templates` 仅返回当前账号的模板。首次响应为 `{"revision":0,"data":null}`。保存、删除或导入带模板的备份时，用 `POST /api/question-templates` 提交完整列表。模板和练习分别加密保存，各自维护 `revision`。普通答题请求不携带模板。

```json
{
  "uid": "000000002",
  "revision": 0,
  "data": [
    {
      "schema": "quiz-ledger/template@1",
      "name": "数学习题",
      "defaults": {"id":"Q1","unit":"U1","type":"true_false","question":"1/2 等于 0.5。","answer":true},
      "required": ["topic"]
    }
  ]
}
```

模板列表最多 8 MiB，名称为 1–100 个字符且不能重复。`defaults` 须通过单题校验。`required` 可为空数组，也可列出创建题目时必须补齐的字段，限 `topic`、`section`、`difficulty`、`tags`、`explanation`，不得重复。提交 `data: []` 可清空列表。成功后返回新 `revision` 和 `updated`，版本冲突返回 409，处理方式同练习同步。

访客模板保存在当前浏览器中。登录后只加载当前账号的私有模板，不自动上传访客数据。导出的个人备份包含 `prefs.questionTemplates`，导入缺少该字段的旧备份会保留已有模板。删除私有题库不会删除独立保存的模板。

## 纠错、举报和目录补充

| 方法与路径 | 参数与行为 |
|---|---|
| `POST /api/tickets` | 登录用户传 `category`（`correction` 或 `report`）、内置或公开的 `bank`、题号 `question` 和说明 `message`（1–1,000 字）。服务端保留当时的题干和答案，返回 201 和 `id`。公开题库被下架时，作者可传 `category:"appeal"`、`bank`（公共 ID）和 `message` 申诉，同一题库同时只能有一条待处理申诉（重复返回 409）。申诉不会自动恢复公开。 |
| `POST /api/directory/request` | 允许访客。传 `school`、`department` 和学校官网资料链接 `message`，仅新增学校可不填院系。成功返回 201 和 `id`；同一学校与院系已有待审申请时返回 `{duplicate:true}`，不重复入队。待审队列满（默认 200，`DIRECTORY_QUEUE_CAP`）返回 503 和 `retryAfter`。60 天未处理的申请标为 `expired`。申请只在站长采纳后进入目录。 |
| `GET /api/tickets` | `own` 为本人最近 100 条及回复。站长另有最多 100 条待处理的 `open` 列表，最早提交的优先。 |
| `POST /api/owner/tickets` | 站长传 `id`、`state`（`resolved` 或 `dismissed`）和 1–500 字的 `reply`。采纳目录申请会立即更新注册候选。处理纠错与举报只记录回复，修订题库须单独走更新流程。 |

常见响应码包括 400 格式或目录项错误、401 未登录或凭据无效、403 无权限或来源不匹配、404 资源不存在或不可见（未在 `server/policy.mjs` 声明的路由一律 404）、409 状态冲突、413 文件过大、415 请求类型错误、426 客户端版本过旧须刷新页面、429 请求过多（附 `Retry-After` 与 `retryAfter` 秒数）、503 服务或功能暂停、507 存储空间不足。每个响应带 `X-Request-Id`，反馈问题时请提供。

## 排行榜

仅账号站登录用户可用，`Cache-Control: no-store`，同源校验与限流同其他私有接口。公开 API 主机和 Pages 不提供任何榜单数据。

| 方法与路径 | 参数与行为 |
|---|---|
| `GET /api/rankings/settings`、`POST /api/rankings/settings` | 读取 `{enabled,version,noticed}`。修改传 `{enabled,version}`，`version` 落后返回 409 和服务器当前设置；`{ack:true}` 记录已阅读参榜提示。默认参与。 |
| `POST /api/rankings/rounds` | 传 `{nonce,items:["bankId:questionId",…]}`（≤5,000），可带 `started`、`practice`（练习轮次的开始时间与标识）、`prefVersion`（开局前读到的参榜版本）和 `age`（本页时钟量出的开局至今毫秒数，服务端换算成自己的时间，不受设备时钟偏差影响）。同一 `nonce` 重试返回同一轮次；已被例行清理的轮次再登记返回 `stale`。账号一旦调整过参榜开关（`version > 0`），若请求同时缺少 `prefVersion`、`started`、`age`（如升级前已打开的 `923b714` 旧页面），返回 HTTP 426 `{error,reason:"client_refresh_required",refreshRequired:true}`，使旧页单次停止重试、保留个人练习并提示刷新；其他未携带当前 `prefVersion` 或 `now - age` 早于该版本生效时间的请求返回 `{stale:true,reason:"participation_changed",prefVersion}`。从未变更过开关（`version === 0`）的新老账号仍允许无 `prefVersion` 立即登记。返回 `{round,expires,items,ineligible,prefVersion}`；未参榜返回 `{enabled:false}`，未阅读提示返回 `{notice}`。 |
| `POST /api/rankings/answers` | 传 `{round,key,response}`。服务端按登记时固定的版本判分，返回 `{counted,correct}` 或 `{counted:false,reason}`。同轮同题只入账一次，重发返回第一次结果。 |
| `POST /api/rankings/rounds/{id}/finish` | 结束轮次，之后不再计分。结轮前服务端核对账号练习记录中的 `rankPending`：若仍存在该轮已确认代存但尚未计分的题目，暂不关闭并返回 `{ok:false,pending:[…]}`，由客户端合并补交后再结轮；全部确认后关闭并返回 `{ok:true}`。 |
| `GET /api/rankings/accuracy?bankId=…&page=&size=` | 单库正确率榜（每页 ≤50），含本人名次与状态。 |
| `GET /api/rankings/volume?page=&size=` | 全站刷题量榜，仅总正确率 ≥70% 者入榜。 |
| `GET /api/rankings/banks` | 可选题库列表。 |
| `GET /api/owner/rankings/verify`、`POST /api/owner/rankings/rebuild` | 站长核对或从计分事实重建汇总。 |

`RANKINGS_PAUSED=1` 时榜单与计分返回 503，普通练习不受影响，退出选择与已有成绩保留。

## Omni 和 Quiz 的共享头像

[图案目录](../js/avatars.js)按固定编号保存。搭配是含四个整数的对象，`id` 为主体（0–89），`bg` 为背景（0–17），`rim` 为边框（0–11），`tone` 为点缀色（0–11）。`avatarFavorites` 最多可保存 512 组不同的搭配。只保存编号，收藏仅对本人开放。注册及激活可省略头像和收藏，默认使用赤狐学者、日光、月桂和松绿（`{"id":0,"bg":12,"rim":4,"tone":0}`），收藏为空，版本从 0 开始。

首次启动时，服务校验数据密钥，在同一数据库事务中重置所有已激活账户的头像、移除旧背景字段并写入 `metadata` 的 `avatar-collection-v1` 记录。记录值是处理的账户数。失败会回滚且不启动服务。正常重启会跳过已完成的迁移。旧版字符串头像和 `avatarColor` 参数已停用。

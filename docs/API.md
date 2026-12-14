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
| `GET /api/public`、`GET /api/public/{publicId}` | 公开目录与题库允许跨域读取。目录含课程名 `title`、代码 `code`、`author`（匿名为 `null`）、可选 `school`、版本及题量。前端组合搜索，无须传递账号信息。内置题库由静态文件提供。 |
| `GET /api/directory` | 注册及激活目录。`schoolRegions` 按索引对应 `schools`，海外选项用两位地区码，原有及后续申请的条目用空串。`departments`、`schoolMajors` 按校提供候选，`common` 和 `majors` 包含通用选项。`international` 指明英文通用子集及许可信息。`aliases` 仅用于显示和搜索。提交时使用目录值和 `grades` 中的年级。 |
| `POST /api/register` | 提交 `username`、`password`、`school`、`department`、`major`、`grade`，可选 `email`、`avatar` 和 `avatarColor`。新密码须为 8–20 个字符，至少包含一个英文字母和一个数字，允许符号。`grade` 使用目录中的入学年份字符串，例如 `2025级`。注册成功后自动登录。 |
| `POST /api/activate` | 仅首次激活站长。密码和可选头像规则同注册。另加 `activation`，由服务器校验一次性激活码。 |
| `POST /api/login`、`POST /api/logout` | 登录提交 `username` 和 `password`，仅当密码已核对且站长启用了双重验证时，缺少验证码的请求返回 HTTP 403 和 `mfaRequired: true`，此时尚未创建会话。前端再显示动态码或备用码输入框，提交原凭据及字符串 `otp`。退出提交空对象，服务端撤销当前会话。 |
| `GET /api/me` | 仅当前会话的资料。头像图案 `avatar` 默认为 `fox`，背景色 `avatarColor` 默认为 `auto`，保留各插画的原色。旧密码仍可登录。访客返回 `{"user":null}`。 |
| `POST /api/account/avatar` | 登录后提交图案和可选背景色，例如 `{"avatar":"rocket","avatarColor":"mint"}`。省略颜色时保留现有背景。仅接受 [avatarGroups 和 avatarColors](../js/validation.js) 中的标识，注册和激活也适用。头像由 Quiz 和 Omni 共享，独立于本机界面配色。 |
| `GET /api/banks` | 本人的题库摘要和审核状态。 |
| `POST /api/banks` | 上传私有 JSON，初始状态为 `private`。 |
| `GET /api/banks/{id}` | 本人或站长可读的原始 JSON 对象。 |
| `GET /api/banks/{id}/preview` | 本人或站长可读的公开字段预览。发布时会换成新的随机公共 ID。 |
| `POST /api/banks/{id}/submit` | 本人提交如 `{"version":1,"signed":false,"school":"中国海洋大学"}`，状态从 `private` 变为 `pending`。 |
| `POST /api/banks/{id}/withdraw` | 本人撤回待审稿，恢复为 `private`。 |
| `POST /api/banks/{id}/remove` | 本人删除私有原件，待审稿同时消失。已发布的独立公共副本继续保留。 |
| `GET /api/owner/queue` | 仅站长可查看的待审队列。 |
| `POST /api/owner/review/{id}` | 仅站长可提交 `{"decision":"approved","feedback":""}` 或 `{"decision":"rejected","feedback":"请核对第 3 题"}`。建议一并传回队列的 `submitted` 时间戳，防止对已撤回再投的稿件操作。审核和发布在同一数据库事务内完成。 |
| `GET /api/owner/users/{九位UID}` | 仅站长可以按完整 UID 查询指定用户资料和题库摘要，不返回密码、密码哈希或会话。 |

投稿时建议传入预览时的 `version`。学校课程须明确提交与开课学校完全一致的 `school`，公开副本保留开课学校、课程名称和开设学期。通用题库可提交 `{"version":1,"signed":false}`，公开副本保留通用分类、题库名称和已填写的考试年份，不附带学校。用户资料中的学校不会自动公开。只有 `signed:true` 才会公开用户名。原始 `meta`、导言区及其他未声明字段不会公开。请核对题目、解析、图形和更新说明。撤回及删除可提交 `{}`。

## 版本与更新

| 方法与路径 | 说明 |
|---|---|
| `POST /api/banks/{id}/versions` | 本人提交 `{base,bank,note}`。`base` 是现有私有版本号，`bank` 是完整 JSON 对象，`note` 是 1–300 字的更新说明。成功返回 201 和新 `version`，状态回到 `private`。 |
| `GET /api/banks/{id}/versions` | 本人或站长查看私有历史，按版号倒序返回 `number`、`created`、`note`。路径追加 `/{number}` 可获取该版原件。 |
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
| `/api/account/delete` | 普通用户传当前 `password` 和 `confirm:"DELETE"`。注销并清除私有题库和历史、题目模板、练习进度与草稿、其他私人数据、署名和会话。公共版本及学校标签保留，UID 不复用。 |

邮箱验证码 15 分钟内可用一次。同一用户同一用途只保留最新验证码。未配置发件服务时，申请发信和找回密码返回 503。

## 练习同步

`GET /api/practice` 仅返回当前用户记录。首次为 `{"revision":0,"data":null}`。写入用 `POST /api/practice`，提交完整快照，最多 8 MiB。成功后以返回的 `revision` 进行下一次写入。

```json
{
  "uid": "000000002",
  "revision": 0,
  "data": {"stats": {}, "history": [], "notes": {}, "daily": {}, "round": null}
}
```

`data` 对应练习备份的数据部分，排除 `prefs`。历史最多 5,000 条。`uid` 必须与当前会话一致，版本落后返回 409。请保留本页副本，再由用户决定读取新记录或用本页覆盖，禁止遇到版本冲突就强制重试。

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
| `POST /api/tickets` | 登录用户传 `category`（`correction` 或 `report`）、内置或公开的 `bank`、题号 `question` 和说明 `message`（1–1,000 字）。服务端保留当时的题干和答案，返回 201 和 `id`。 |
| `POST /api/directory/request` | 允许访客。传 `school`、`department` 和学校官网资料链接 `message`，仅新增学校可不填院系。成功返回 201 和 `id`。 |
| `GET /api/tickets` | `own` 为本人最近 100 条及回复。站长另有最多 100 条待处理的 `open` 列表，最早提交的优先。 |
| `POST /api/owner/tickets` | 站长传 `id`、`state`（`resolved` 或 `dismissed`）和 1–500 字的 `reply`。采纳目录申请会立即更新注册候选。处理纠错与举报只记录回复，修订题库须单独走更新流程。 |

常见响应码包括 400 格式或目录项错误、401 未登录或凭据无效、403 无权限或来源不匹配、404 资源不存在或不可见、409 状态冲突、413 文件过大、415 请求类型错误、429 请求过多。

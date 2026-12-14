# Omni 与 Quiz Ledger 共用账号

[Omni 总览](https://account.hatsuyuki.app/omni/) · [账户](https://account.hatsuyuki.app/omni/#account) · [题库](https://account.hatsuyuki.app/omni/#practice)

账号站在同一个 HTTPS 主机上提供两个入口。使用同一主机时，登录一次即可进入两边，退出也会一起生效。主域名是 [account.hatsuyuki.app/omni/](https://account.hatsuyuki.app/omni/)，Render 地址是同一服务的备用入口。浏览器会按域名保存会话。换域名时需要重新登录，原账号、UID 和数据不变。

## Omni 独立域名

[omnii.dev](https://omnii.dev/) 由当前生产服务提供。根路径进入 `/omni/`，`www.omnii.dev` 转到主域。原有账号站和 Render 备用入口继续使用原路径。登录账号、UID 与数据库共用，各域名分别保存会话。访客的本地练习记录不会跨域传递，请先备份。

部署时在 Render 为同一个生产服务添加根域，在 Cloudflare 为根域与 www 分别添加指向 `hatsuyuki-backend.onrender.com` 的 CNAME，代理关闭。保持原来的 APP_ORIGIN 和 PUBLIC_API_ORIGIN，避免更改旧入口与公共接口的权限。需要从新域发起 Outlook 授权时，在现有 Microsoft Entra 应用的 Web 平台中新增 `https://omnii.dev/api/omni/outlook/callback`，保留原回调地址。

## 用户与数据

- 两个入口都调用同一套注册、登录、账号资料、双重验证、投稿审核和练习同步逻辑。Quiz 已有用户可直接登录。站长沿用 UID 000000001，不会再次初始化。当前邮件投递功能仍取决于账号服务的邮件配置。
- 在任一入口的「我的账户 → 更换头像」中，均可使用林间手记、墨线肖像和星野漫游共 90 枚主体。点击「保存头像与收藏」后，搭配和收藏随账号同步。两处都读写同一份加密资料。首次升级时，所有已激活账号（含站长）统一换成赤狐学者的默认搭配，此后重启不会重置用户选择。
- 共用 Render 实例、1 GB 持久盘及其中的 `ledger.sqlite`。沿用 `users`、`sessions`、`practice`、题库和审核表。同一账户的刷题记录无需复制或迁移。
- 新表 `omni_documents` 的主键为 `(uid, kind)`，外键指向同库的 `users.uid`。内容使用现有数据密钥加密，认证上下文包含 UID、类别和版本。删除共享账号会级联删除该 UID 的 Omni 文档。请先分别导出日历、随笔、会议笔记和练习记录。Quiz 的清空练习操作只处理练习数据。
- 服务按当前会话确定 UID。普通用户和站长均只能读取自己的 Omni 文档。原题库的站长审核权限与 Omni 私人内容分开。未登录时，日历和学习记录只供当前页面临时体验，登录或刷新前请导出。
- 线上 API 为同源 `GET` 和 `POST /api/omni/{calendar|blog|conference|homepage}`。两种请求都需当前会话和匹配的 `X-Quiz-Uid`。写入还需同源 Origin 和 JSON 正文，包含读取时取得的 `revision` 和完整的 `data`。数据没创建时版本为 0。版本过期返回 409，先导出未同步内容，再刷新核对。不会自动覆盖另一设备的修改。
- 可选主页链接按 UID 加密保存在 `omni_homepages` 中，计入共享容量，注销账号时级联删除。此链接只供本人使用。保存时 `data` 仅含 `url`，接受最长 2048 个字符的 HTTP 或 HTTPS 网址，空字符串表示清除。
- 每位用户的日历、随笔、会议笔记分别以 2 MiB、2 MiB、1 MiB 的 JSON 为上限。全部 Omni 文档的密文总上限为 128 MiB。按需使用，未预占磁盘，未购买新资源。SQLite 索引、事务日志、题库及备份另占空间，运维时需要检查可用容量。

## 科研

科研在登录后可用，使用同一账号的会话。文献库、笔记、Notebook 和附件使用按 UID 派生的密钥分别加密，存放在独立的科研目录。每个文件上限 16 MiB，单个账号的附件合计上限 32 MiB，索引和正文数据库上限 16 MiB。全站科研占用上限 256 MiB，写入时为共享磁盘保留 128 MiB 空间。注销时清除该账号的科研目录，未完成的清理由服务自动重试。

用户主动导出的 ZIP 可直接读取，请妥善保管。浏览器在隔离框架中执行 Notebook，所需运行文件在构建镜像时下载并核对 SHA-256。

## 云端与本机

云端使用 Quiz Ledger 的布局、主题、字体、语言、导航和账户表单。学习日历沿用 Omni 编辑器，使用浏览器隔离框架，不直接接触账号会话。学习随笔与会议笔记各自提供 Markdown、公式、草稿和导入导出。「个人主页」打开当前账号保存的外部网址，尚未设置时显示填写入口。Outlook 通过 [Microsoft Graph 授权](https://github.com/Hatsuyuki017/Omni/blob/main/docs/Outlook.md)提供每个账户独立的邮件摘要。

### 邮件摘要

- 登录后，`GET /api/omni/mail` 按 UID 返回连接状态、更新时间和当前摘要。同一路径的 POST 接受 connect、sync 和 disconnect。站长在首次开通时可用 configure 登记应用 ID，服务器会复核密码和已启用的双重验证。
- 授权回调位于 `/api/omni/outlook/callback`。服务器验证一次性 state、登录会话和回调域名，再用 PKCE 与证书签名向微软换取令牌。公钥证书可从 `/api/omni/outlook/certificate.cer` 下载。旧的签名上传入口已关闭。
- `omni_outlook` 的主键是 UID，删除账户时级联删除。表内加密存储刷新令牌、增量游标和候选摘要，密文计入共享容量。服务在原有 Render 进程中按数据库的下次同步时间执行，重启会继续处理到期任务。总览每分钟检查更新。

原本机程序和桌面小组件仍可在 Mac 上使用。旧的本机用户、密码、日历文件、Outlook 授权、邮件摘要及私有会议归档不会自动上传，也不会按同名账号合并。需要迁移时，先核对登录的 UID，然后用原日历和 Blog 的导出功能保存备份，在 Omni 云端对应模块导入。请单独保管原 Mac 副本。

## 维护

源码在 [Omni](https://github.com/Hatsuyuki017/Omni) 的 `cloud/` 和 `public/`。账号、数据库连接、权限检查和界面外壳在 [Quiz Ledger 后端分支](https://github.com/Hatsuyuki017/Quiz/tree/hatsuyuki-backend)。推送到 `main` 后，Omni CI 会在临时数据库上测试并构建云端模块。Quiz 的默认分支每 15 分钟检查一次新版本，重新构建并通过集成测试后更新共享后端。可在 [Quiz Actions](https://github.com/Hatsuyuki017/Quiz/actions) 手动运行以提前检查。GitHub 的定时任务可能排队。云端只同步公开源码生成的文件，禁止上传本机数据库、密钥、邮件和私人笔记。

手动构建时，从 Omni 仓库根目录运行，`QUIZ` 指向该后端分支的工作目录。

```sh
python3 -B cloud/research/prepare.py "$QUIZ/server/research"
python3 cloud/build.py "$QUIZ/server/omni"
cp cloud/omni.test.mjs "$QUIZ/tests/omni.test.mjs"
cd "$QUIZ"
node --test tests/*.test.mjs
node tests/ui.mjs
```

界面测试需要 linkedom。构建只读取指定的公开编辑器源码与样式，生成宿主模块、页面脚本、样式和隔离日历。部署后核对两个入口、账号登录状态、记录版本和数据库持久化。科研服务、阅读器和运行时依赖的改动需要在账号宿主仓库同步提交。可在该仓库运行 `python3 -B tools/ci.py --omni ../Omni` 核对配套版本，Omni 工作目录需是已提交的干净版本。

备份时暂停写入，保存共享 SQLite 的一致性副本、隐私日志和整个 `/data/research/production-v1` 目录。在线复制科研目录时，对其 `.lock` 持有共享文件锁，直到复制完成。SQLite 单库备份不含科研文件。另行保管原数据密钥。恢复时核对注销记录和 UID，再开放访问。应用回滚保留新增表、科研目录和密钥。

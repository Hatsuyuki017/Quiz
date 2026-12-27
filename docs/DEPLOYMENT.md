# 从本地试用到 GitHub Pages

[公共题库](https://study.hatsuyuki.app/)由 GitHub Pages 托管。[账号站](https://account.hatsuyuki.app/#account)和[公共题库列表](https://api.hatsuyuki.app/api/public)使用同一个 Render Web Service，分别处理私有会话和匿名读取。

[GitHub Pages 使用限制](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)建议避免在 Pages 提交密码。因此 Pages 只请求匿名的公共题库列表和题目。点击登录会进入独立账号站，同一套 Quiz Ledger 界面在那里完成注册、登录、私有练习和审核。会话 Cookie 不发给 GitHub，两个站点的浏览器记录各自独立。

[Quiz 账户](https://account.hatsuyuki.app/#account)和 [Omni 账户](https://account.hatsuyuki.app/omni/#account)均直接打开主域名。GitHub Pages 上的登录、私有题库和举报链接也直接进入主域名。已收藏的 Render 旧链接 `/open/quiz` 和 `/open/omni` 仍可用。

如果账号域名连接被重置，使用[Render 备用激活页](https://hatsuyuki-backend.onrender.com/#activate)或[备用登录页](https://hatsuyuki-backend.onrender.com/#account)。两个入口共用数据库，登录会话按主机名分开。只有当前服务的 `RENDER_EXTERNAL_HOSTNAME` 与指定地址一致时才启用备用站，切换服务时应同步检查 `server/config.mjs` 和测试。

## 1. 本机先跑通

需要 Node.js 24，无运行时 npm 依赖。在项目根目录执行 `node server/local.mjs`。macOS 也可以双击根目录的 `start-local.command`。脚本优先使用系统 Node，找不到时尝试本机 ChatGPT 桌面客户端附带的 Node 24。终端需要保持开启。

1. 访问 [本机站长激活页](http://127.0.0.1:8787/#activate)。把终端显示的一次性激活码填入表单，选好学籍信息并设置你自己的用户名和密码。新库已经预留 `000000001`，普通注册无法拿到这个编号。即使他人先完成普通注册也一样。
2. 访问 [本机首页](http://127.0.0.1:8787/)，用另一个浏览器配置文件注册普通用户。普通账号从 `000000002` 开始，按数据库成功写入顺序分配。用户名忽略大小写，UID 尾号可能重复，不能用来登录或鉴权。
3. 以普通用户身份上传模板并试做，投稿后回到站长主页刷新审核队列。确认预览后发布，在未登录的浏览器刷新公共题库，检查是否能看到新课程。
4. 按 Ctrl+C 停止服务。本机数据库在 `~/.quiz-ledger-local/db/ledger.sqlite`，本机密钥在 `~/.quiz-ledger-local/local.key`。只使用测试资料。首次激活前每次重启都会换码，激活后不再生成可用的激活码。

本机启动脚本将验证邮件和重置邮件预览打印到终端。用虚构邮箱注册，在「个人主页 → 账户与安全 → 验证邮箱」输入终端中的验证码。退出后可在登录页用「忘记密码」试验重置。本机预览不发送邮件，切勿向他人展示终端记录。

本地测试库与线上库相互独立。将代码部署到新的线上库时需要单独激活线上站长账号。不要把测试数据库、密钥或激活码上传到仓库。

## 2. 发布静态入口

[公共站点](https://study.hatsuyuki.app/) 由 [gh-pages 分支的 quiz-static.yml](https://github.com/Hatsuyuki017/Quiz/blob/gh-pages/.github/workflows/quiz-static.yml) 独立发布。保持 Settings → Pages → Source 为 GitHub Actions。使用当前开发仓库 `apps/quiz/tools/pages.py` 生成静态文件，验证 `index.html` 包含 `landing/home.js` 和练习入口、`practice.html` 加载 `js/offline.js`，再将审核后的完整产物更新到 `gh-pages`，保留该分支的工作流。上线后分别检查首页和练习页。

本分支的 `tools/pages.py` 只供旧版练习页本地测试。发布其 `_site/` 会覆盖新版首页。请勿把服务目录、数据库或密钥放入静态文件。

### 旧版后台流程

[后台工作流](https://github.com/Hatsuyuki017/Quiz/actions/workflows/pages.yml) 保留测试、Omni 同步与 Render 发布步骤，已移除 Pages 发布权限和上传步骤。合并请求仅运行测试。推送到 `hatsuyuki-backend` 或手动运行可能触发旧后台部署。定时任务每小时第 7、22、37、52 分钟检查 `Omni/main`，仅在上游提交和 `server/omni/source.txt` 不同时继续同步及发布。

## 3. 部署账号站

选择支持一个长期运行的 Node 24 进程或 Docker 容器、独占持久化磁盘、HTTPS 的服务。可用平台默认的 HTTPS 子域名。这个版本使用单实例 SQLite，临时文件系统会在重启或重新部署时丢失数据。不要启动多个副本共用数据库。若平台不能挂载持久盘，继续使用纯静态版。

旧版后台流程使用 `hatsuyuki-backend` 分支的 Dockerfile 和挂载在 `/data` 的持久盘。使用公开 Git 仓库地址。GitHub Actions 仅在专门的发布步骤读取仓库密钥 `RENDER_DEPLOY_HOOK`，通过 `ref` 指定测试通过的提交。部署后比对 `/api/health` 的 `X-Quiz-Revision` 响应头，并检查题库、Omni 和日历。自动发布失败时，在 Render 中核对提交及日志。保留同一持久盘和原密钥。带盘重启可能短暂中断服务。先备份数据库和密钥。

现有 Render 实例的两个独立随机值由控制台生成。使用 `RENDER_DATA_SECRET` 恢复数据库，每次重启保持原值。首次激活时由站长本人使用 `OWNER_ACTIVATION_CODE`，完成后只移除该激活变量。不要将实际内容写进代码、文档或聊天。

其他全新实例也可以在可信设备执行一次 `node server/keys.mjs`，改用 `DATA_KEY` 和 `OWNER_SETUP_HASH`，单独保存激活码。两套同用途的变量不可混填。

| 配置 | 用法 |
|---|---|
| `APP_ORIGIN` | 账号服务对外 HTTPS 地址，当前为 `https://account.hatsuyuki.app`，无末尾斜杠和路径。 |
| `PUBLIC_API_ORIGIN` | 当前为 `https://api.hatsuyuki.app`，只提供公开读取和健康检查。 |
| `DATA_KEY` | 加密密钥，必须长期保存。更换或丢失后旧资料无法解密。请在与数据库分开的地方保留离线副本。 |
| `OWNER_SETUP_HASH` | 一次性站长激活码的 SHA-256 摘要。站长激活成功后删除该变量并重启。 |
| `DATA_DIR` | 持久盘绝对路径，须在源码目录之外，例如 `/data`。容器内要让 `node` 用户可写。 |
| `PORT` | 默认 `8787`。平台自动分配端口时使用平台值。 |
| `MAIL_FROM` | 发件邮箱地址，仅填写已获服务商授权的邮箱，不带显示名。发信相关变量可全部留空，此时不能验证邮箱或重置密码。 |
| `SENDGRID_API_KEY` 或 `RESEND_API_KEY` | 二选一，与 `MAIL_FROM` 一同设置。使用只允许发信的密钥，绝不写入前端或工作流。 |
| `TRUST_PROXY` | 默认关闭。仅在入口代理会覆盖外来 `X-Real-IP` 且客户端不能直连进程时设为 `1`，否则保持关闭。 |

**Node 部署**使用启动命令 `node server/main.mjs`。**容器部署**使用项目根目录的 `Dockerfile`，挂载持久盘到 `/data`。这两种方式都需要由托管平台或入口代理终止 TLS，阻止外网直接访问进程的 HTTP 端口，关闭请求正文及 Cookie 日志，并允许至少 8 MiB 的请求体通过。单个题库上限为 2 MiB，练习同步请求上限为 8 MiB。默认每个来源地址每十分钟最多 60 次账号请求、15 次注册或激活请求。代理未提供可信客户端地址时，所有用户会共用代理的额度。

1. 先检查账号站的 `/api/health` 返回 `{"ok":true}`。在该站的 `/#activate` 使用一次性激活码设置站长账号。只在实际账号站输入密码。
2. 将 `js/config.js` 中的 `accountOrigin` 改为与 `APP_ORIGIN` 完全相同的公开地址。将 `publicOrigin` 设为 `PUBLIC_API_ORIGIN`。这个文件只能写公开地址。若将来迁移 Pages 仓库，记得同步修改 `server/config.mjs` 中的返回链接。
3. 修改前端配置后按第 2 节当前选择的发布方式更新 Pages。点击私有题库应进入账号站。测试从 Pages 匿名读取已审核内容，再用第二个普通账号验证看不到第一人的私有内容。此后普通投稿审核通过即可随刷新出现，无需重发 Pages。

### 启用验证邮件和找回密码

- 暂无自有域名时，可用 [SendGrid 单发件人验证](https://www.twilio.com/docs/sendgrid/ui/sending-email/sender-verification)试运行。在发信服务完成地址验证，将此地址填入 `MAIL_FROM`，设置 `SENDGRID_API_KEY` 后重启。服务商建议生产发送使用[域名认证](https://www.twilio.com/docs/sendgrid/for-developers/sending-email/sender-identity)。站点仍可用 GitHub Pages 和平台子域名。
- 已具备可用发件身份时，也可以选择 [Resend](https://resend.com/docs/api-reference/emails/send-email)。配置 `RESEND_API_KEY` 和 `MAIL_FROM`。不要同时启用两家服务。发信服务会处理收件地址和验证码，请在隐私说明中告知用户。线上 HTTPS 配置禁止终端邮件预览。
- 用自己的测试邮箱注册并验证，检查真实收件和垃圾邮件文件夹，再测试密码重置和旧会话失效。验证码区分用途，15 分钟有效，重发后以最新一封为准。收到成功提示只代表请求已受理，请在服务商后台核对投递结果。未绑定或未验证的邮箱无法用于找回。

### 启用站长双重验证

在站长个人主页进入「账户与安全 → 开启双重验证」。输入当前密码，把页面给出的密钥手动加入验证器，使用基于时间的动态码（TOTP，SHA-1，6 位，30 秒），在 10 分钟内输入首个动态码。将随后显示的 8 个一次性备用码离线保存，关闭后无法再次查看。请在另一个浏览器中等待下一枚动态码，用登录页的「站长双重验证」展开输入框测试登录。

启用和关闭双重验证都会撤销站长的其他会话。更换设备前，请用现有动态码或备用码和密码关闭，再重新绑定。密码找回不会关闭双重验证。如果验证器和备用码都遗失，站长没有自助绕过验证的入口。

## 4. 数据和访问边界

- SQLite 以自增整数分配 UID，客户端在个人主页默认只显示末三位，点击可看自己的九位完整编号。只有服务端判断当前会话属于 UID 1 时才开放站长权限。
- 个人资料、私有题库及各版正文、更新说明、摘要、练习、反馈、验证器密钥和审核评语用 AES-256-GCM 加密，用户名用带密钥的摘要查找。密码使用随机盐和 scrypt，参数为 N=65536、r=8、p=2。数据库中仍有 UID、状态、时间和关联关系等运行信息。
- 会话令牌、邮箱验证码和备用码只保存摘要。生产会话 Cookie 使用 HttpOnly、Secure、SameSite=Lax，12 小时过期。写请求要求账号站同源，私有接口不开放跨域读取。公共接口不接收登录凭据。资料访问规则见 [接口说明](API.md)。
- 这是服务端加密。控制运行环境或同时取得密钥和数据库的人有能力解密。请只给项目拥有者分配生产环境、托管密钥和备份的管理权限。不要给投稿者或日常代码贡献者生产权限。发布后任何访客都能复制公共题库。
- 更新旧安装前先停服备份，保留原 `RENDER_DATA_SECRET` 或原 `DATA_KEY`，再以新代码启动同一数据库。启动时会补建表。旧邮箱需验证，旧题库按第 1 版读取。早期已发布副本未保存私有原件关联，无法自动认领。旧原件首次再投通过会新建公共条目，站长应核对重复内容。
- 用户注销会清除当前库的私有数据和署名，公开题目、学校标签、历史版本、更新说明及已采纳的目录项保留。备份、他人已下载的副本和邮件不会随之消失。请约定备份到期清理周期，恢复数据后复核并重新执行备份日之后的删除请求。站长不能自助注销。
- 备份时可先停服，完整复制 `DATA_DIR` 到加密备份位置，包括可能存在的 WAL 文件。恢复时先在隔离环境挂载副本，配置原 `RENDER_DATA_SECRET` 或原 `DATA_KEY`，清空 `sessions` 和 `challenges` 表使旧会话与邮箱验证码失效，并检查站长动态码配置和已用备用码是否回退，再验证登录、私有题库和公有数据。上线前至少做一次恢复演练。
- 上线前请核对托管地区和访问速度，公布运营者联系方式、资料用途、保留期限及更正或删除渠道。请先用测试账号验收，避免收集不必要的真实资料。

## 5. 回归检查

```sh
node --test tests/*.test.mjs
python3 tools/build.py --check
```

可选的页面联调使用 `linkedom` 模拟 DOM。安装到临时目录后运行，测试不会连接真实服务或写入生产库。

```sh
tmp_dir=$(mktemp -d)
npm install --prefix "$tmp_dir" --ignore-scripts linkedom
QL_TEST_DOM="$tmp_dir/node_modules/linkedom/worker.js" node tests/ui.mjs
node tools/preview.mjs
QL_TEST_DOM="$tmp_dir/node_modules/linkedom/worker.js" node tests/preview.mjs
```

测试覆盖离线题库、注册目录与补充、账号隔离、验证码、双重验证、注销、练习同步与冲突、纠错举报、版本与署名、组合搜索及 HTTP 解析。邮件测试使用模拟发件接口。正式发布前还应在桌面及手机真实浏览器验证字体、布局、跨站跳转和 HTTPS Cookie。

参考 [GitHub Pages 自定义工作流](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)、[OWASP 密码存储指南](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) 和 [会话管理指南](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)。

## 运维手册

生产核对表、加密备份与隔离恢复、监控告警、限流与发信预算、存储配额、迁移与回滚、停用开关和发布检查见 [OPERATIONS.md](OPERATIONS.md)。

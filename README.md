# Quiz

[公共题库](https://study.hatsuyuki.app/) · [登录与练习](https://hatsuyuki-backend.onrender.com/) · [Omni](https://hatsuyuki-backend.onrender.com/omni/) · [构建与发布记录](https://github.com/Hatsuyuki017/Quiz/actions/workflows/pages.yml)

Quiz 按学校、课程和学期组织练习，支持错题、练习同步、私有题库和投稿审核。Omni 与 Quiz 共用账户、会话和数据库。

## 开发与发布

默认分支为 `hatsuyuki-backend`。请先拉取最新版本。改动可通过合并请求进行测试，推送到默认分支会在测试通过后自动发布到 Render 和 GitHub Pages。保留 `main` 和 `gh-pages` 的历史内容。Omni 的云端源码在 [Omni](https://github.com/Hatsuyuki017/Omni) 仓库，更新经自动集成后写入本分支。开发时请先拉取自动生成的提交。

安装 Node.js 24 和 Python 3.12 后，在项目根目录运行 `node server/local.mjs`。macOS 也可双击 `start-local.command`。分别访问 [Quiz 本机版](http://127.0.0.1:8787/) 和 [Omni 本机预览](http://127.0.0.1:8787/omni/)。测试账号与线上账号独立。请只使用测试资料。

```sh
tmp_dir=$(mktemp -d)
npm install --prefix "$tmp_dir" --ignore-scripts linkedom@0.18.12
QL_TEST_DOM="$tmp_dir/node_modules/linkedom/worker.js" python3 tools/ci.py
```

[投稿与课程维护](docs/CONTRIBUTING.md) · [部署、数据库与恢复](docs/DEPLOYMENT.md) · [Omni 同步范围](docs/OMNI.md) · [接口](docs/API.md)

请勿提交数据库、密钥、私人资料、邮件或运维记录。

<p align="center">
  <strong>简体中文</strong> · <a href="./README.en.md">English</a>
</p>

<h1 align="center">
  <a href="https://study.hatsuyuki.app/"><img src="./docs/assets/quiz-ledger.svg" width="100%" alt="Quiz Ledger"></a>
</h1>

<p align="center">
  <strong>按学校、课程和学期查找大学题库，在线练习、记笔记、重做错题。</strong>
</p>

<h3 align="center"><a href="https://study.hatsuyuki.app/">访问 Quiz Ledger 官网 · study.hatsuyuki.app ↗</a></h3>

<p align="center">
  <a href="https://github.com/Hatsuyuki017/Quiz/actions/workflows/pages.yml"><img src="https://github.com/Hatsuyuki017/Quiz/actions/workflows/pages.yml/badge.svg?branch=hatsuyuki-backend&amp;event=push" alt="Quiz CI and release"></a>
  <a href="#本地运行"><img src="https://img.shields.io/badge/Node.js-24-21615a?logo=nodedotjs&amp;logoColor=white" alt="Node.js 24"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-9f522f" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://study.hatsuyuki.app/#home"><strong>直接练习 ↗</strong></a>  ·
  <a href="https://account.hatsuyuki.app/#account">登录与同步</a>  ·
  <a href="#内置课程">课程目录</a>  ·
  <a href="#分享题库">题库投稿</a>  ·
  <a href="#本地运行">本地运行</a>
</p>

## 先试一道题

**STATX 303 · 随机过程**　单选题，改编自 [MC01](https://github.com/Hatsuyuki017/Quiz/blob/7583feb6997f2f48abe6521f054919ecd9560e93/banks/2026-s2/statx303.json#L1743)。

看封面上的马尔可夫链。从 1 出发，留在 1 和走到 2 的概率各为 50%。从 2 走到 1 的概率为 20%。

**从状态 1 出发，走完两步时处在状态 1 的概率是多少？**

**A**　0.35　　 **B**　0.25　　 **C**　0.50　　 **D**　0.65

<details>
<summary>展开答案与解析</summary>

**A · 0.35**。两步后位于状态 1 的路径有两条。

| 路径 | 概率 |
| :--- | ---: |
| 1 → 1 → 1 | 0.5 × 0.5 = 0.25 |
| 1 → 2 → 1 | 0.5 × 0.2 = 0.10 |

两条路径互斥，概率相加得到 **0.35**。如果你选了 B，可能只算了连续两步留在原地的情况，漏掉了先离开再回来的那条路。

</details>

## 开始练习

1. 打开[公共题库](https://study.hatsuyuki.app/#home)，选择「阿德莱德大学」。出现「开设学期」后选 **26S2**，在「课程名称」中选择 **Stochastic Processes**，再勾选对应的课程卡片。
2. 在「本轮设置」中选择「未做过」，把题量设为 **10**，点击「开始作答」。也可以按章节、题型和已有的难度标注筛选。
3. 选择或输入后会自动保存草稿，可以直接翻题、回看和修改。点击「提交」立即查看本题解析，或在结束本轮时统一交卷。没有作答的题会跳过，待自评题逐题确认后结算。
4. 提交后查看解析，用 Markdown 和 LaTeX 记下解法。下次可以继续未完成的练习，或只练「错题集」中错误率高于 30% 的题。

**访客进度保存在当前浏览器。** 换设备或清理数据前，请在「备份与设置」中导出备份。如果要在多台设备上同步作答、笔记和进度，请在练习前[登录账号站](https://account.hatsuyuki.app/#account)。公共站和账号站的本地练习记录相互独立。

[Omni](https://account.hatsuyuki.app/omni/) 提供学习日历、随笔和会议笔记。它与 Quiz Ledger 共用账号、会话和数据库。同一域名下登录一次即可使用两边。若账号域名暂时无法打开，可使用 [Render 备用入口](https://hatsuyuki-backend.onrender.com/)，换域名后需要重新登录。

**头像与收藏随账号同步。** 在「我的账户」选择「更换头像」，从林间手记、墨线肖像、星野漫游中挑选主体，再搭配背景、边框和点缀色。「收藏搭配」会把当前组合加入收藏册，点击「保存头像与收藏」后，两边都会更新。

## 内置课程

[仓库目录](./banks/catalog.json)收录了 **2 所高校、5 门课程、919 道题**。点击课程名可查看对应的 JSON 源文件。

| 学校 | 学期 | 课程 | 题数 |
| :--- | :--- | :--- | ---: |
| 阿德莱德大学 | 26S2 | [STATX 303 · Stochastic Processes](./banks/2026-s2/statx303.json) | 232 |
| 阿德莱德大学 | 26S2 | [AO · Advanced Optimisation](./banks/2026-s2/advanced-optimisation.json) | 150 |
| 阿德莱德大学 | 26S2 | [STAT 3006 · Computational Statistics](./banks/2026-s2/stat3006.json) | 150 |
| 中国海洋大学 | 2026 春季 | [毛泽东思想和中国特色社会主义理论体系概论](./banks/sizheng/mao.json) | 245 |
| 中国海洋大学 | 2026 春季 | [习近平新时代中国特色社会主义思想概论](./banks/sizheng/xi.json) | 142 |

阿德莱德大学的三门课来自 [Quizzz](https://github.com/Hatsuyuki017/Quizzz)。在「备份与设置 → 界面语言」中可以切换中英文。题干和解析保留原文。

## 分享题库

打开「题库投稿 → 题目模板」可自定义题干、选项、参考答案、必填项和评分规则。保存模板方便下次复用。每道题点击「加入题库」，完成后下载题库 JSON。可直接试用[全部 11 种题型的示例](./templates/all-types.zh.json)或[四种基础题型模板](./templates/bank.template.json)。你也可以直接使用 Quizzz 的题库。在[题库投稿](https://study.hatsuyuki.app/#contribute)页面选择 `.json` 文件即可在浏览器中校验。`.figures.json` 只存配图，请选择对应的题库主文件。

- **自己练习**　登录后，在「个人主页」核对学校、课程名称和开设学期。考研真题等可选择「通用题库」，无需学校和学期，考试年份选填。然后选择「保存到私有题库」。只有你自己可以查看；站长仅在你投稿待审时看到公开字段预览，需要原件时须由你在个人主页限时授权。
- **公开分享**　在私有题库中单独确认投稿，可以署名或匿名。站长审核通过后，公开副本才会出现在公共题库。
- **加入内置课程**　按[贡献指南](./docs/CONTRIBUTING.md)登记课程、校验题库并更新离线包，向 `hatsuyuki-backend` 提交 Pull Request。

请只分享你有权发布的内容。发现题目有误时，登录后点击「纠错 / 举报」，说明你的判断依据。

## 本地运行

安装 **Node.js 24** 即可启动完整服务，无需安装运行时 npm 依赖。

```sh
git clone --branch hatsuyuki-backend https://github.com/Hatsuyuki017/Quiz.git
cd Quiz
node server/local.mjs
```

打开 [Quiz](http://127.0.0.1:8787/) 或 [Omni](http://127.0.0.1:8787/omni/)。macOS 用户也可以在下载项目后双击 [start-local.command](./start-local.command) 启动。按 `Ctrl+C` 停止服务。

本地测试数据库保存在 `~/.quiz-ledger-local/db/ledger.sqlite`，与生产数据库隔离。请使用虚构资料。测试站长功能时，在[本地激活页](http://127.0.0.1:8787/#activate)输入终端显示的本地激活码。邮件验证码也只在终端预览。

<details>
<summary><strong>校验题库与运行完整测试</strong></summary>

使用 Python 3.12 和 Node.js 24 在项目根目录运行校验。仅校验题库时无需安装 TeX。

```sh
python3 tools/build.py --check
```

完整测试还需要 npm 安装界面测试依赖。以下命令将界面测试依赖安装到临时目录，检查题库、数据库隔离、账号、界面和离线预览。

```sh
tmp_dir=$(mktemp -d)
npm install --prefix "$tmp_dir" --ignore-scripts --no-audit --no-fund linkedom@0.18.15
QL_TEST_DOM="$tmp_dir/node_modules/linkedom/worker.js" python3 tools/ci.py
```

</details>

<details>
<summary><strong>开发分支、Omni 同步与自动发布</strong></summary>

本仓库的默认分支 `hatsuyuki-backend` 维护旧版后台，`main` 保留历史版本，`gh-pages` 存放当前静态站点。维护旧版后台前先运行 `git pull --ff-only`，获取自动同步的提交。

Pull Request 会触发自动测试。[后台工作流](https://github.com/Hatsuyuki017/Quiz/actions/workflows/pages.yml) 保留旧版后台测试、同步和 Render 发布步骤。官网与练习页由 [gh-pages 分支的独立工作流](https://github.com/Hatsuyuki017/Quiz/blob/gh-pages/.github/workflows/quiz-static.yml) 发布。

工作流每 15 分钟检查一次 [Omni 的 main 分支](https://github.com/Hatsuyuki017/Omni)。发现新版本时，它会重新构建云端模块，通过集成测试后更新共享后端。

请勿向仓库提交数据库、密钥、私人题库、个人资料、邮件或运维记录。

</details>

## 开发文档

[题库格式](./schema/bank.schema.json) · [接口文档](./docs/API.md) · [院校目录](./docs/DIRECTORY.md) · [Omni 同步范围](./docs/OMNI.md) · [部署、备份与恢复](./docs/DEPLOYMENT.md)

项目代码采用 [MIT 许可证](./LICENSE)。

## 排行榜与隐私

登录账号站后可在「排行榜」查看两个榜：每套题的正确率榜，以及全站刷题量榜（总正确率不低于 70% 才上榜）。默认参与排行榜，其他登录用户可以看到你的账号用户名和榜单成绩，可随时在个人主页或榜单页关闭。关闭后你会从所有榜单移除，仍可看榜和练习，关闭期间的作答不会补记。成绩由服务器按题库版本判分，个人记录里的填空自评不影响榜单。游客、Pages 静态站和公共 API 都不提供榜单数据。注销账号会删除参榜设置、轮次和成绩。

Rankings (signed-in account site only): a per-bank accuracy board and a site-wide volume board (overall accuracy of at least 70 %). You take part by default; other signed-in users see your username and board results. Turn it off any time in My account or on the Rankings page. Results are graded by the server; self-assessed fill-ins never change the boards. Guests, the static site and the public API receive no ranking data. Deleting your account deletes your ranking settings, rounds and results.

账号数据：个人主页可查看并撤销设备会话、修改密码、查看已用存储、导出全部个人数据（附校验值）。练习只上传变化的部分；在本页搜题时不上传任何内容。

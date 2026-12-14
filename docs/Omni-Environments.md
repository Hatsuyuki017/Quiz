# Quiz 在 Omni 中的环境边界

Quiz 是 Omni 的刷题模块。三套公开模板和发布计划统一维护在 Omni 仓库的 `environments/`。这里保留现有账号、练习和云端宿主代码，测试站由独立分支部署。

在配套的 Omni 目录执行以下命令，最后一个参数指向本仓库。

```sh
python3 -B tools/check_environments.py --quiz ../Quiz
```

Omni 在临时目录构建并核对 `server/omni/` 的内容，然后通过标准输入将公开参数交给 [离线检查工具](../tools/check-omni-environments.mjs)。工具用现有 `readConfig` 和 `createApp` 模拟三套独立环境。每套使用独立内存库，在同一环境内验证 Omni 和刷题共用会话。无需真实账号、邮件授权或持久盘。

测试站打包时单独处理现有 Pages 跳转、账号链接和题库模板地址，确保它们不会将测试用户带到生产站。检查工具提示外链时，仍需在实际测试域名验证浏览器请求。不要用生产 Pages 构建配置或正式站验收脚本测试。

当前 `hatsuyuki-backend` 仍负责自动发布，会定时检查 Omni 的 `main`。受邀测试服务及其启动脚本留在独立分支。不要向其他 agent 的工作目录写入生成文件。

# Dolphin 智能体中心 · DeepSeek Harness

在 DSH 侧栏里安排多个工作区的任务，跟进智能体的提问，验收结果，并查看本地开发服务的状态和日志。

Manage tasks across DeepSeek Harness workspaces, continue existing sessions and monitor local development services. The interface is in Simplified Chinese.

![任务看板演示](screenshots/board.png)

## 安装

使用 Node.js 24.2 或更高版本。插件声明的 DSH 兼容范围为 `>=0.3.0-rc.4 <0.4.0`。在 DSH 的「插件」中添加 `dolphin-agent-center`，或按当前配置选择一条命令。

```sh
# DSH Desktop
dsh plugin --profile desktop add dolphin-agent-center

# DSH Web
dsh plugin --profile web add dolphin-agent-center
```

启用后重新打开客户端，从侧栏进入「Dolphin 智能体中心」。插件使用 DSH 已配置的模型和工作区，无需单独填写 API Key。若新版本尚未在镜像出现，请稍后重试。

## 试用一条任务

1. 在 DSH 中添加测试工作区并配置可用模型。进入看板，刷新项目列表。
2. 选择项目，输入「只读查看 README，列出启动项目的步骤，不执行命令」，点击发布并调度。
3. 打开卡片查看进度，在卡片里回答问题或打开原会话。确认结果后点击「验收通过」。
4. 需要按顺序执行时，给下一条任务设置前置任务。前置任务验收通过后，看板才会请求调度后续任务。项目规划还需要启用 brainstorming 和 writing-plans 两项技能。

## 本地开发服务

运行中心识别工作区内的开发脚本，可启动、停止、重启托管服务并查看日志。请先安装工程依赖和相应的 npm、pnpm 或 yarn，核对脚本、环境和数据库目标。仅在可信项目中启用此功能。关闭面板后服务可能继续运行，请在运行中心手动停止不再需要的服务。

![运行中心演示](screenshots/runtime.png)

## 权限与数据

- 任务、附件、草稿、工作区路径、服务配置和日志保存在本机用户目录下的 `~/.agent-center/dsh/`。DSH 负责保存会话和模型配置。
- 摘要和分类会将任务正文提交给所选模型。执行任务时，智能体可按授权读取项目文件和任务附件。模型用量按所选提供方计费。避免提交密钥和不应发送给模型的资料。
- 新会话默认沿用宿主权限。服务管理会以本机用户身份执行项目脚本、检查进程与本地端口。导出或分享日志前请检查敏感内容。
- 升级前结束任务、停止托管服务并退出客户端，再备份上述数据目录。卸载插件后，本地数据可能保留。

## 兼容性与反馈

当前为试用版。已在 macOS、Node.js 24.11.1 和 DSH Web 0.3.0-rc.4 下用模拟模型验证主要流程。桌面端、真实模型授权和原生 Windows 仍待完整验证。截图使用演示数据。

请通过 [GitHub Issues](https://github.com/ShubertWang/dolphin-agent-center/issues) 反馈问题，附上系统、DSH 和插件版本及脱敏后的复现步骤。

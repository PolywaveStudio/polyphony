# 安全反馈

发现可能泄露数据、绕过审批或让别人控制工作台的问题时，**请不要公开提 issue**。

1. 打开仓库的 [Security 页面](https://github.com/PolywaveStudio/polyphony/security)，点「Report a vulnerability」私下提交。只有你和维护者能看到。
2. 如果没有这个按钮，请提一个标题为「请求安全联系方式」的 issue，不要写任何细节，维护者会回复私下联系的办法。

请写明：

- 版本（`git rev-parse HEAD` 的结果）和 macOS 版本
- 怎样重现，能造成什么后果
- 用虚构内容演示。请不要附上真实对话、密钥、`data/` 或用过的安装目录

这是个人维护的项目，没有固定的回复时限，也没有漏洞奖金。只修复 `main` 上的最新版本。

## 使用前要知道

- 工作台只监听 `127.0.0.1`，没有登录密码。能在这台电脑上以你的身份运行的程序，也能访问它。请不要用端口转发或反向代理把它公开到网上。
- Agent 能做什么，取决于你选的审批方式和 Claude Code、Codex 自己的权限设置。「完全访问权限」会跳过大部分审批，只用于一条对话的下一次发送。
- 手机传图开启后，会在 `4778` 端口接受同一网络里的上传，30 分钟后自动关闭。
- 代理设置能保证什么、不能保证什么，见 [README](README.md#使用代理)。

*To report a vulnerability, please use GitHub's private "Report a vulnerability" form under the Security tab rather than a public issue.*

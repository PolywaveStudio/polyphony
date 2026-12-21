[![Polyphony｜隔几天回来，也能接着做。把 Claude Code 和 Codex 放进同一个工作台，下方是项目概览。](docs/polyphony.jpg)](https://polywave.cn/polyphony/)

# Polyphony

**AI 按对话存，人按任务记。** Polyphony 是一款 macOS 本机工作台。它根据 `TASKS.md`，把 Claude Code 和 Codex 的对话整理到同一张任务卡上。隔几天回来，先看上次做到哪、成果在哪、下一步做什么，再回到原对话继续。

[查看交互演示](https://polywave.cn/polyphony/) · [安装与启动](#安装与启动) · [数据与隐私](#数据与隐私)

*A local dashboard that ties Claude Code and Codex conversations to the tasks in a `TASKS.md` file, so you can see where each task stands, open what was delivered, and jump back into the original conversation. macOS only; the UI is in Chinese.*

> 界面目前只有中文。仅在 macOS 上用过。

## 能做什么

- **任务卡**：每个任务显示最后结论、最近对话、成果在哪、下一步，内容取自 `TASKS.md` 和对话记录。

  ![任务卡展示最后结论、最近对话、成果和下一步](docs/desktop-task.webp)

- **项目概览**：打开一个项目，先看正在做的那件事，再看最近交付和最近对话；左侧按状态列出全部任务，可以查找。

  ![项目概览：当前任务、最近交付和最近对话](docs/desktop-project.webp)

- **对话关系**：同一个任务常常分散在好几条对话里。这里按任务编号自动分组，哪条对话碰过哪个任务、两个 Agent 在哪里接过手，一眼能看出来。点任意一条可以聚焦，再点进原对话。

  ![对话关系：按任务编号把 Claude 和 Codex 的对话排在一张网格里](docs/desktop-graph.webp)

- **回到原对话**：点任务卡上的最近对话，直接回到那条 Claude / Codex 对话继续发。
- **打开成果**：对话里交付的网页原型、图片、文件，在工作台里直接打开预览。
- **换 Agent 接着做**：Claude 额度用完时，交给 Codex 继续；交接信息已经写好，原对话不压缩、不删除，随时能回去。

  ![额度用完时换 Agent](docs/desktop-relay-quota.webp)

- **只拦需要你批准的操作**：Agent 要执行需要确认的命令时才提醒你；设为「离开」后自动拒绝并记进「待你决定」清单，回来再处理。
- **搜索**：对话、任务、工作区文件放在同一个搜索框里。

![打开成果](docs/desktop-artifact-open.webp)

*截图里的项目和对话都是虚构的演示数据。*

## 需要

- macOS
- Node.js 24 LTS（用到内置 `node:sqlite`），不依赖第三方包
- [Claude Code](https://docs.anthropic.com/claude-code)（命令行版，已登录）
- Codex：ChatGPT 桌面版自带的 Codex，或命令行版 `codex`（已登录）。目前只整理在桌面版和 VS Code 里开的 Codex 对话，直接在终端里开的不会列出来
- 可选：VS Code 和 Claude Code 扩展。「在 VS Code 继续」会用到

## 安装与启动

```sh
git clone https://github.com/PolywaveStudio/polyphony.git
cd polyphony
cp polyphony.env.example polyphony.env   # 至少填上 POLYPHONY_WORKSPACE
```

直接运行：

```sh
node server.mjs
```

打开 <http://127.0.0.1:4777>。首次启动会读一遍本机对话，对话多时需要一两分钟。

想开机自动运行，用 launchd 常驻服务（读取 `polyphony.env`）：

```sh
service/install.sh                    # 安装并启动
python3 service/manage.py restart     # 空闲时重启，有任务在跑会拒绝
service/uninstall.sh                  # 卸载
```

之后双击 `start.command` 即可打开。

服务会自己找 Node.js 24 或更新的版本，Homebrew、官方安装包、nvm、fnm、Volta、asdf、mise 和 nodenv 装的都能找到；装在别处时，在能运行 `node` 的终端里执行 `service/install.sh`，会记下它的位置。

## 工作区约定

工作区是你放项目的文件夹，Polyphony 认这几样：

```
my-workspace/
├── TASKS.md          任务表（没有时首次启动自动生成模板）
└── 项目/
    └── <项目名>/      一个项目一个文件夹
```

`TASKS.md` 里的任务表一行一个任务：

```markdown
| 编号 | 任务 | 负责 | 状态 | 产物 | 交接 | 下一步 |
|---|---|---|---|---|---|---|
| T001 | 给作品集加一个提问入口 | Claude | doing | `项目/作品集/` | 方案已定，原型待做 | 让 Codex 按方案实现 |
```

- 编号用 `T` 加三位数字。在对话里提到任务号（如「做 T001」），这条对话就会归到 T001 的任务卡下；也可以在界面里手动归属。
- 「产物」列写 `项目/<名称>/...`，任务会归到对应项目。
- 可选：`data/title-alias.json` 按对话标题把没写任务号的对话归到项目，格式 `[["作品集", "portfolio|作品集"]]`。
- 可选：`data/graph-labels.json` 按你的标题习惯缩短「对话关系」里的名字，格式 `{"title": [], "chat": [], "grid": [["^作品集改版", "改版"]]}`，每条是 `[正则, 替换为]`。`title` 作用于任务和对话标题，`chat` 只作用于对话，`grid` 只作用于网格表头。
- 手机传来的截图默认存到工作区的 `素材/截图收件箱/`。

## 配置

直接启动和常驻服务都读取安装目录的 `polyphony.env`，已有环境变量优先。支持路径开头的 `$HOME` 和 `~`。配置文件按键值读取，不执行 shell 命令。常驻服务请把配置写入文件，修改端口前先在空闲时卸载常驻服务，修改后再安装。

| 变量 | 作用 | 默认 |
|---|---|---|
| `POLYPHONY_WORKSPACE` | 工作区路径 | `~/my-workspace` |
| `PORT` | 端口 | `4777` |
| `POLYPHONY_PROXY` | 设置后，工作台发起的 Claude / Codex 请求必须经这个本机代理；代理不可用时拒绝启动 Agent，不会直连 | 不设，按本机网络 |
| `CLAUDE_BIN` | Claude Code 可执行文件 | `~/.local/bin/claude`、Homebrew 等常见位置，再找 PATH 里的 `claude` |
| `CODEX_BIN` | Codex 可执行文件 | ChatGPT 桌面版自带的，否则 PATH 里的 `codex` |
| `POLYPHONY_INIT` | 设为 `0` 不自动生成 `TASKS.md` 模板 | 开 |
| `WORKBENCH_DATA_DIR` | 索引与状态目录 | `data/` |
| `WORKBENCH_PROTECTED_ROOTS` | 不允许移进回收站的目录，相对工作区，逗号分隔 | 不设 |

可选：`WORKBENCH_CURRENT_CHROME=1` 让 Agent 操作你当前的 Chrome，需要先在 `chrome/` 里 `npm install`。

## 数据与隐私

**整理和搜索对话在本机完成。发送消息或让另一个 Agent 接手时，相关内容会发给对应的 AI 服务。**

- **本机索引**。工作台扫描 `~/.claude/projects/` 和 `~/.codex/`，仅索引工作目录位于当前工作区内的对话。无法确认目录的对话会跳过。每个工作区有自己的 `data/index-<工作区标识>.db`。建立索引不会把对话上传给 AI 服务。索引里含有对话内容，请勿将 `data/` 提交到仓库或分享给他人。
- **升级与清理**。升级前请显式指定原工作区。旧版 `data/index.db` 保留在原处，不会自动合并。原对话文件删除后，索引仍可能保留正文。若要重建，请先停服并备份，再移走对应的索引库及同名 `-wal`、`-shm` 文件。重启只会重新索引仍存在的来源。其他运行状态可能共享，切换工作区时建议分别设置 `WORKBENCH_DATA_DIR`。
- **发送与接力**。工作台通过已登录的 Claude Code 或 Codex 发起请求。请求可能包含你的消息、附件、相关对话上下文和工具读取的文件内容。跨 Agent 接力时，交接摘要也可能发给另一家服务。发送前请检查简报和附件，移除密钥及无权分享的内容。
- **后台用量查询**。如果安装了 CodexBar，工作台可能在后台通过 Claude Code 查询订阅用量。即使没有发送消息，这项查询也可能联网。
- **手机传图**。工作台主界面只监听 `127.0.0.1`。手动开启「截图收件箱」的手机上传功能后，工作台会额外在所有网络接口监听 `4778` 端口，30 分钟后自动关闭。请在可信网络中使用，并妥善保管带随机口令的上传链接。
- 工作台里删除的文件先进回收站，`TASKS.md`、`AGENTS.md`、`.git` 等受保护，不能删。

## 来历

我是体验设计师，这个工作台是我和 Claude、Codex 一起做出来、自己每天在用的。代码里的注释和提交记录多是中文。欢迎提 issue。

## 许可证

[MIT](LICENSE)

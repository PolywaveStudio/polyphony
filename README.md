[![Polyphony｜隔几天回来，也能接着做。把 Claude Code 和 Codex 放进同一个工作台，下方是项目概览。](docs/polyphony.jpg)](https://polywave.cn/polyphony/)

# Polyphony

**AI 按对话存，人按任务记。** Polyphony 是一款 macOS 本机工作台。它根据 `TASKS.md`，把 Claude Code 和 Codex 的对话整理到同一张任务卡上。隔几天回来，先看上次做到哪、成果在哪、下一步做什么，再回到原对话继续。

[查看交互演示](https://polywave.cn/polyphony/) · [安装与启动](#安装与启动) · [数据与隐私](#数据与隐私) · [安全反馈](SECURITY.md)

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
- **三种审批方式**：「请求批准」和「帮我批准」是长期设置。「完全访问权限」不是：它只用于你选定的那条对话的下一次发送，发出后恢复原来的方式，不影响其他对话和换 Agent 接手，刷新页面后不保留。
- **搜索**：对话、任务、工作区文件放在同一个搜索框里。

![打开成果](docs/desktop-artifact-open.webp)

*截图里的项目和对话都是虚构的演示数据。*

## 需要

- macOS
- Node.js 24 LTS（用到内置 `node:sqlite`），不依赖第三方包
- [Claude Code](https://docs.anthropic.com/claude-code)（命令行版，已登录）
- Codex：ChatGPT 桌面版自带的 Codex，或命令行版 `codex`（已登录）。目前只整理在桌面版和 VS Code 里开的 Codex 对话，直接在终端里开的不会列出来
- 系统自带的 Python 3（`/usr/bin/python3`）：常驻服务和双击 `start.command` 会用到，只运行 `node server.mjs` 不需要。提示缺少时，执行 `xcode-select --install`
- 可选：Google Chrome。Agent 需要打开网页时，工作台会启动一个独立的 Chrome，不使用你日常的登录和浏览记录。没装 Chrome 时，只有这项功能不可用
- 可选：VS Code 和 Claude Code 扩展。「在 VS Code 继续」会用到

已在这些版本上用过：macOS 15.7（Apple 芯片）、Node.js 24.15、Claude Code 2.1.296、Codex CLI 0.179.0-alpha.5.1（ChatGPT 桌面版自带）、Google Chrome 159。Claude Code 和 Codex 更新很快，其他版本可能有差异；Intel 机型没有试过。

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
├── TASKS.md          任务表（没有时首次启动自动生成模板，并附一份示例交接）
└── 项目/
    └── <项目名>/      一个项目一个文件夹
        └── lanes/
            └── T001-Claude-提问入口/
                └── HANDOFF.md    交接文件（可选，写法见下）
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

### 交接文件

每做完一段，让 Agent 把结果写进 `HANDOFF.md`。任务卡会直接读它，隔几天回来或者换另一个 Agent，都从这里接上。不写也能用，任务卡会改用任务表和最近对话里的内容。

放在 `项目/<项目名>/lanes/<任务号>-<名字>/HANDOFF.md`，文件夹名必须以任务号加 `-` 开头。模板：

```markdown
# T001 · 给作品集加一个提问入口

状态：doing
新增：
- 入口放在首屏下方，点开后先给三个推荐问题
- 手机上改成底部弹出
产物：`项目/作品集/`
风险：推荐问题还没有拿真实访客试过
下一步：让 Codex 按方案实现
```

| 字段 | 写什么 | 在任务卡上 |
|---|---|---|
| 状态 | `doing`、`done`、`blocked` 等 | 任务状态 |
| 新增 | 这一轮新得到的结论，一行一条 | 最后结论，最多显示 3 条 |
| 产物 | 用反引号包住的 `项目/...` 路径，文件要真实存在 | 成果在哪 |
| 风险 | 还没验证或要留意的事 | 注意 |
| 下一步 | 接手的人先做什么 | 下一步；和任务表里的意思相近时只显示一条 |

- 字段名要写在行首，后面跟冒号。
- 再做一轮时，在文件末尾另起一行写 `---`，下面接着写新的一轮。任务卡取最新一轮，没写的字段沿用上一轮。

工作台不会替 Agent 写交接。想让它们每次自动写，把这句放进工作区的 `CLAUDE.md` 和 `AGENTS.md`：

> 做完一段后，把结果写进 `项目/<项目名>/lanes/<任务号>-<你的名字>-<简称>/HANDOFF.md`，依次写：状态、新增、产物、风险、下一步，每项以「字段名：」开头。文件已存在时，在末尾加一行 `---` 再写新的一轮。

## 配置

直接启动和常驻服务都读取安装目录的 `polyphony.env`，已有环境变量优先。支持路径开头的 `$HOME` 和 `~`。配置文件按键值读取，不执行 shell 命令。常驻服务请把配置写入文件，修改端口前先在空闲时卸载常驻服务，修改后再安装。

| 变量 | 作用 | 默认 |
|---|---|---|
| `POLYPHONY_WORKSPACE` | 工作区路径 | `~/my-workspace` |
| `PORT` | 端口 | `4777` |
| `CLAUDE_BIN` | Claude Code 可执行文件 | `~/.local/bin/claude`、Homebrew 等常见位置，再找 PATH 里的 `claude` |
| `CODEX_BIN` | Codex 可执行文件 | ChatGPT 桌面版自带的，否则 PATH 里的 `codex` |
| `POLYPHONY_INIT` | 设为 `0` 不自动生成 `TASKS.md`、示例项目和交接模板 | 开 |
| `WORKBENCH_DATA_DIR` | 索引与大部分状态的目录，不含全部数据，见[数据放在哪](#数据放在哪) | `data/` |
| `WORKBENCH_CURRENT_CHROME` | 设为 `1` 时，Agent 可以操作你正在用的 Chrome。使用前先在 `chrome/` 里运行 `npm install`，并在 Chrome 里同意连接 | 关 |
| `WORKBENCH_NO_CLAUDE` | 设为 `1` 时，不在后台查询 Claude 订阅用量 | 不设 |
| `WORKBENCH_PROTECTED_ROOTS` | 不允许移进回收站的目录，相对工作区，逗号分隔 | 不设 |

## 数据与隐私

**整理和搜索对话在本机完成。发送消息或让另一个 Agent 接手时，相关内容会发给对应的 AI 服务。**

- **本机索引**。工作台扫描 `~/.claude/projects/` 和 `~/.codex/`，仅索引工作目录位于当前工作区内的对话。无法确认目录的对话会跳过。每个工作区有自己的 `data/index-<工作区标识>.db`。建立索引不会把对话上传给 AI 服务。索引里含有对话内容，请勿将 `data/` 提交到仓库或分享给他人。
- **升级与清理**。升级前请显式指定原工作区。旧版 `data/index.db` 保留在原处，不会自动合并。原对话文件删除后，索引仍可能保留正文。若要重建，请先停服并备份，再移走对应的索引库及同名 `-wal`、`-shm` 文件。重启只会重新索引仍存在的来源。其他运行状态可能共享，切换工作区时建议分别设置 `WORKBENCH_DATA_DIR`。
- **发送与接力**。工作台通过已登录的 Claude Code 或 Codex 发起请求。请求可能包含你的消息、附件、相关对话上下文和工具读取的文件内容。跨 Agent 接力时，交接摘要也可能发给另一家服务。发送前请检查简报和附件，移除密钥及无权分享的内容。
- **后台用量查询**。如果安装了 CodexBar，工作台可能在后台通过 Claude Code 查询订阅用量。即使没有发送消息，这项查询也可能联网。
- **手机传图**。工作台主界面只监听 `127.0.0.1`。手动开启「截图收件箱」的手机上传功能后，工作台会额外在所有网络接口监听 `4778` 端口，30 分钟后自动关闭。请在可信网络中使用，并妥善保管带随机口令的上传链接。
- 工作台里删除的文件先进回收站，`TASKS.md`、`AGENTS.md`、`.git` 等受保护，不能删。

### 数据放在哪

`WORKBENCH_DATA_DIR` 只管索引、接力、设置和发送记录。下面这些始终在安装目录里：

- `user-state.json`：对话归属、置顶等标记
- `回收站/`：移进来的原文件
- `附件/`：发送过的非图片文件（图片存在工作区的 `素材/截图收件箱/`）
- `用量/`：额度读数
- `data/chrome-profile/`：独立 Chrome 的登录状态
- `data/*.log`：常驻服务的日志

**请不要打包或分享用过的安装目录。** 要给别人用，请让对方重新克隆一份。

## 测试

```sh
node --test tests/regression.mjs
```

在临时目录里用假的 Claude 和 Codex 运行，不联网，也不读你的对话。会临时占用本机 4889、4891、4892 端口。

## 反馈与安全

普通问题欢迎提 issue，请先去掉截图和日志里的对话内容、路径和密钥。安全问题请不要公开提交，做法见 [SECURITY.md](SECURITY.md)。

## 来历

我是体验设计师，这个工作台是我和 Claude、Codex 一起做出来、自己每天在用的。代码里的注释和提交记录多是中文。

## 许可证

[MIT](LICENSE)

# DSH KDE 通知回到会话

[English](README.md) · [验证记录与边界](docs/VALIDATION.md) · [MIT 许可证](LICENSE)

这是面向 **本机 KDE/Wayland 桌面、DSH web profile** 的 `dsh-notify-plugin` 伴随插件。点击 KDE 原生通知，复用配置的默认 Firefox 中第一个匹配的本机 DSH 标签页；没有匹配页才新建，并打开通知自己的会话。

**这不是零配置版。** 必须填写默认浏览器 desktop 标识和真实 Firefox 可执行文件，并通过上游支持的方式交接原生通知通道。插件不会另起浏览器桥接服务器，也不是浏览器 Notification API；点击时不需要 Agent 实时派发工具。

## 功能

- 每次点击通过已有 FoxMCP HTTP 连接重新发现 profile、窗口和标签页，不保存易变的数字 ID。
- 按窗口编号、标签页位置选择首个匹配的非隐私本机 DSH 页；不把远端 DSH、隐私页、本机 API 或静态资源页当成导航目标。
- 有匹配页就复用，没有才新建。只有确认默认应用匹配且 Firefox 已停止时才尝试启动浏览器。
- 调用 DSH 公开 Client 导航，核对真实 mainView 与 Conversation 面板，不把“提交了一个 URL”当成成功。
- 会话确认后，通过 KWin WindowsRunner ActivateAction 激活经 PID/真实可执行文件、窗口几何与标题唯一性核验的窗口，再独立观察浏览器焦点；不全局降低防抢焦点策略、不加载 KWin 脚本。
- 通知正文/default 动作与可见“打开会话”按钮共用同一路由。普通关闭通知不导航，不自动答题、审批、发消息或授权。

## 前置条件

- Node.js **24 或更新版本**；CI 覆盖 Node 24/26。
- DSH 兼容声明为 `^0.2.3-alpha.3`，集成按该预发行 API 测试；不能据此认为范围内的所有后续版本都做过桌面验收。
- KDE/Wayland、KWin WindowsRunner D-Bus 接口，以及已有的 `notify-send`、`gdbus`、`busctl`、`xdg-settings`、`xdg-open`、`pgrep`。
- DSH Host 以桌面用户运行，并继承正确的 Plasma 会话环境，特别是 `DBUS_SESSION_BUS_ADDRESS`。Host、Firefox 和 loopback FoxMCP 服务应位于同一桌面机器。
- 已安装并激活 [btboys/dsh-notify](https://github.com/btboys/dsh-notify)，已有 [FoxMCP](https://github.com/ThinkerYzu/foxmcp) HTTP 服务且 Firefox 扩展已连接。
- 能读取已核验 Firefox 进程的 `/proc/<pid>/exe`。无法核验归属或存在歧义时会失败，而不是猜测并激活别的窗口。

## 安装与配置

本次发布标识为 **package version `2026.11.28`**、**GitHub tag `20261128`**。通过带 tag 的 GitHub bundle 安装：

```sh
dsh plugin --profile web add github:VirgilMing/dsh-kde-notification-links#20261128
```

两个浏览器必填项为空时，bundle 可以正常加载，但回跳功能处于待配置状态；配置前点击会返回 `CONFIG_REQUIRED`，不会执行任何浏览器动作。通过 DSH 支持的配置编辑器或自己拥有的配置层填写，并检查安装和激活结果；如果 DSH 明确要求重启，按其结果处理。本包没有自动生成或自建的设置页面。

### 1. 核对默认浏览器

读取默认浏览器的 desktop 标识：

```sh
xdg-settings get default-web-browser
```

将结果中的 `.desktop` 标识填入 `defaultBrowserDesktop`。`browserExecutable` 必须对应经核验的运行中 Firefox 进程 `/proc/<pid>/exe` 所显示的**真实可执行文件**，不是 shell 包装器、启动脚本或猜测的 PATH 命令。浏览器安装路径变化后需同步核对。

`profileName` 是 FoxMCP profile 名称，不是浏览器发行版或进程归属的证明。留空只允许自动选择唯一连接的 profile；有多个连接时应明确配置名称，重名会拒绝。请自行确认所选连接属于配置的默认 Firefox。

### 2. 只配置本插件自己的行

下面示例**只描述本包自己的行**。先替换 desktop 和路径占位值，再通过当前 DSH 支持的配置流程应用：

```yaml
- id: kde-notification-links
  name: dsh-kde-notification-links
  config:
    mcpUrl: http://127.0.0.1:3000/mcp
    baseUrl: http://127.0.0.1:3080/
    profileName: ""
    defaultBrowserDesktop: YOUR_FIREFOX.desktop
    browserExecutable: /absolute/path/to/firefox-bin
    maxPending: 24
    timeoutMs: 12000
    sound: true
```

| 配置项 | 默认值 | 含义 |
| --- | --- | --- |
| `defaultBrowserDesktop` | 空，**必填** | 已核验的默认浏览器 `.desktop` 标识。 |
| `browserExecutable` | 空，**必填** | 用于核验窗口进程归属的真实 Firefox 绝对路径。 |
| `profileName` | 空 | 唯一连接自动选择，或明确指定唯一名称。 |
| `mcpUrl` | `http://127.0.0.1:3000/mcp` | 已存在的本机 FoxMCP HTTP 端点，不启动服务。 |
| `baseUrl` | `http://127.0.0.1:3080/` | 本机 DSH 应用地址，匹配协议、端口及应用路径。 |
| `timeoutMs` | `12000` | 每次开始处理点击后的期限；串行队列等待另计。 |
| `maxPending` | `24` | 同时拥有的待处理原生通知上限。 |
| `sound` | `true` | 允许正常通知提示音，仍受桌面策略控制。 |

地址只接受支持的 loopback HTTP(S) URL；相同协议、端口及应用路径的 `127.0.0.1` 与 `localhost` 可作为本机别名匹配。普通配置字段更改会重启此插件，不是 volatile 热修改字段。

### 3. 安全交接原生通知通道

公开 bundle **只 insert 自己的行**，不覆盖或重写上游 `notify` 配置。请通过上游支持的配置方式，只关闭其普通 `channels.system.enabled` 通道，保留当前事件过滤、前缀、其它通道及凭据。

**不要用仅包含 `system.enabled: false` 的片段替换整个上游 raw config。** DSH 的配置覆盖可能替换完整对象，而不是深层合并。上游设置界面不可用时，应先核实支持的配置编辑方式，不要猜一个可能破坏其它配置的补丁。

如果上游普通 system 通道仍开启，本插件为避免重复通知会跳过自己的投递并记录警告。本插件消费上游的 `notify/send`，不会另造一套上游尚未发出的事件检测。

不要同时启用公开版与接管相同原生通道的本机个人伴随版。准备公开发行不会替换现有个人安装。

## 安全与生命周期

- 原生投递、点击和浏览器回跳由 DSH Host 自主处理，不依赖 Agent 实时调用浏览器工具。
- 同源 Client 消息仅限视图导航和状态查询，不提供答题、审批、任意 URL 或通用 RPC 执行能力。
- 生成的导航 URL 带有界、可撤销 nonce 和截止时间；实际打开前核验活性，核对真实选中会话，成功或失败后清理自己的参数，防止过期链接刷新后重放。
- 会话可能已经切换而系统窗口置前失败；这类部分失败会单独说明，不误报成会话打不开。
- 同会话只保留最新通知，默认最多同时 24 条、最长四小时。没有合法会话标识的状态通知不带导航动作。
- 停用或卸载会关闭自己拥有的等待通知/helper，取消浏览器工作；Host 重启前的旧动作不保证继续有效。
- 公开 bundle 从未拥有上游普通 system 配置，因此停用本插件**不会自动重新打开上游通道**。需要回退时，通过上游支持方式自行恢复该字段，并保留其它配置。

## 验证与边界

详见 [验证来源和桌面验收清单](docs/VALIDATION.md)。个人原型有 148 项隔离回归通过；正文点击、Wayland 置前、首标签复用有前轮用户反馈与 MCP 状态核对。用户随后补充按钮及无本机页新建暂时通过，并确认完全退出 Firefox 后的冷启动通过。这些反馈**不是本轮参数化发行副本独立重跑的端到端测试**。

发行副本没有替换个人安装。多窗口、多屏布局尚未广泛实机验证；目标歧义会拒绝。FoxMCP/扩展可用性和可能存在的单来源脚本授权仍是前提。URL 降级仍复用同一标签页，但可能刷新页面。

## 开发

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm test
npm pack --dry-run --ignore-scripts
```

CI 在 Node 24/26 上执行这些检查，不设定时任务，不执行 npm 发布或创建 GitHub release，也不代表已被官方市场收录。

## 许可证

[MIT](LICENSE)，copyright 2026 Virgil Ming。第三方依赖仍适用各自的许可证。

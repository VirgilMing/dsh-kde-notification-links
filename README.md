# KDE 通知回到 DSH 会话

本机伴随插件：保留 `dsh-notify-plugin` 的事件、摘要和事件过滤，在 Linux 上接管原生通知投递，为通知正文和“打开会话”按钮添加会话回跳。不是浏览器 Notification API，也不需要 Agent 在场。

## 点击行为

1. 通过已在本机运行的 FoxMCP HTTP 服务重新发现 Firefox profile，不保存易变的 profile/tab 数字 ID。
2. 核对默认浏览器仍是配置的 Firefox Developer Edition，选择配置的 profile 名称；重名或不明确时拒绝猜测。
3. 在非隐私窗口中，按窗口编号升序、标签页位置升序，选择第一个本机 DSH 页面。只匹配配置的协议、端口和页面路径；`127.0.0.1`/`localhost` 视为本机别名，远端页面和 API 页面不参与。
4. 有匹配页就复用并激活该标签及窗口；没有才创建新页。浏览器未运行时，只有确认进程不存在且默认应用吻合才启动默认浏览器。
5. 优先向本插件的同源 Client 桥发送会话请求，由 `ctx.uiWorkspace.openSession(sessionId)` 完成标准导航。旧页没有桥或脚本权限不可用时，在同一标签页使用本插件专有 URL 参数重新载入，不额外开页。
6. 会话确认后，通过 KWin 的正式 WindowsRunner ActivateAction 请求置前：每次重新发现 compositor UUID，核验 Firefox 进程可执行文件和目标窗口几何/标题，必须唯一才激活。不加载 KWin 脚本，也不降低全局防抢焦点策略。随后再次观察浏览器实际 focused 和目标标签 active；Run 返回成功本身不算置前通过。

切换会话是纯视图动作：不回答问题、不批准授权、不发送聊天消息，不读写 DSH 私有 DOM 或 localStorage。新页面通过 `dsh-kde-session` 参数保留目标，等 Session/Workspace 列表就绪才导航；成功后只清除此参数。
生成的通知 URL 在成功或失败后都会清除本插件的会话、nonce、期限参数，保留其他 query/hash，避免失败链接在刷新后降格为无期限旧链接。手工无 nonce 的传统会话链接仍按普通视图链接处理。

## 本机配置

- DSH 页面：`http://127.0.0.1:3080/`。
- FoxMCP：`http://127.0.0.1:3000/mcp`，独立短连接，不借用 Agent 的 on-demand 工具，不另起 MCP 服务。
- Firefox profile：`default-release`。这是稳定的配置名称，不是推断浏览器发行版；本机默认 desktop 文件已单独验证指向 Firefox Dev。
- 默认浏览器 desktop 标识：`userapp-Firefox-3S8SY3.desktop`。
- 已核验的 Firefox 可执行文件：`/home/vgm/.local/opt/firefox-dev-ed/firefox-bin`；原生激活使用系统已有的 `busctl` 和当前 KDE 会话 D-Bus，不新增运行时依赖或服务器。
- 正常点击有总体超时；失败显示单独的 KDE 错误通知，不以“新开了一个标签页”冒充复用成功。

## 原生通知的生命周期

- 同一会话只保留最新一条通知，最多同时保留 24 条。
- 可点击通知保持有效直到点击/关闭，最长四小时；不阻塞 Agent 的工具或轮次。
- 默认动作和按钮的行为完全相同；普通关闭通知不会导航。
- 伴随插件卸载/停用时，关闭自己仍在等待的通知和 helper，取消浏览器请求。重新启动 DSH 后，旧进程发出的点击动作不保证仍有效。
- 本 bundle 通过配置层关闭原插件的普通系统通道，避免同一事件弹两条；停用本 bundle 后恢复原插件的投递。其他通道仍由上游插件管理。若上游另有持久化设置强行重新启用普通系统通道，本插件会警告并跳过第二次投递。
- 这是此机器的专用配置层，不是任意 profile 的通用覆盖模板。部署前已脱敏核对有效原通知 raw config 与上游默认完全一致，且没有 `notify/config.json` 持久化覆盖。若另一个 profile 已自定义过滤、前缀或推送参数，必须先做保留检查，不能直接复制本层。

## 安装、停用与开发

这是本机工作目录包，须保留此目录供 profile 链接使用。通过 DSH 插件管理器添加本目录；不要手工编辑 profile 的 manifest 或 patch。停用“**KDE 通知回到会话**”可撤回本功能并恢复原系统通知。

本包没有安装脚本、前端构建步骤或新增后台服务器。依赖为正式 MCP Client SDK；Client 为符合 DSH lazy factory 约定的纯 JavaScript。

```sh
pnpm install --ignore-scripts
pnpm test
```

## 已知限制与验收

- FoxMCP 服务及其 Firefox 扩展必须可用。Firefox 已运行但扩展断开时，不为绕过故障而额外开标签页。
- 多个连接 profile 同名时需要调整配置，不能仅凭名称推断哪个属于默认浏览器。
- Firefox/KDE Wayland 最终是否把窗口置前需要真实点击验收，不能只凭 MCP 成功响应宣称已聚焦。
- 新页或 URL 降级最初只表示导航请求已提交；页面就绪后的 Client 事实才证明会话已选中。
  生产路径使用一次性、可撤销且有绝对截止时间的本机回执；Client 在实际打开前验证回执仍有效，确认真实 mainView/Conversation 后才结算成功。超时、取消或停用后的旧请求不能稍后抢回会话。
- Firefox 扩展首次请求脚本执行权限时可能需要用户批准；不可执行脚本时用同一标签页 URL 路径降级，并仍等待 Client 回执。
- 每次实际处理点击最长 12 秒；同一时刻多次点击按顺序处理。缺少会话元数据的普通状态通知不带导航动作。
- 不可访问、已删除或已归档的目标会话会失败，不会改成别的会话。

### 2026-11-28 初始验证记录（0.1.0，历史）

- 全套隔离回归：122/122 通过；包含 native helper、MCP 标签复用、Client 导航、回执、冷启动早回执、失败 URL 刷新防重放。
- 独立交互/安全评审：代码层面条件通过，定点 64 项子集复核通过；这不等同于真实 KDE/Wayland 验收。
- 本机原通知 raw config 已脱敏核对与上游默认完全一致，且没有 `notify/config.json` 持久化覆盖。
- 已通过 DSH 插件管理器安装并选中，安装返回 `restart-required`，原因 `package-moved`。用户选择稍后重启，因此尚未宣称此伴随层已在当前进程生效。
- 真实通知正文/按钮、首标签复用、新页、最小化/Wayland置前等端到端验收待重启后继续；本轮没有关闭浏览器标签或修改浏览器默认设置。

### 重启后第一轮真实验收

- Host 的原插件与伴随插件均已实测为 active，原标签中的 Client 状态桥能返回真实主会话与 Conversation 状态。
- 创建了一个受控后台测试标签：其 URL 会话入口成功选中指定会话并清理参数；该测试页保留用于两标签复用验收，完成后会清理。
- 正文点击后检查到首个标签会话为目标、本机 DSH 页数仍为两个；但用户明确反馈最小化后仅见任务栏 Firefox 闪烁，未自动置前，因此完整窗口激活验收未通过。
- 此问题随后增加经可执行文件归属、窗口几何和唯一性核验的 KWin WindowsRunner 原生激活阶段解决；没有全局降低防抢焦点策略，也没有加载或保留 KWin 脚本。

### 0.1.1 当前运行与实际验收

- 已热加载生效：插件管理器两次返回 `application: applied`，无须再次重启。当前 profile 已安装并选中 0.1.1。
- 全套回归 **148/148 通过**，其中包含 20 个 KWin 适配器 mock 测试与 6 个窗口焦点集成回归；独立评审已解除本轮代码阻塞。
- 用户真实反馈：**“成功：最小化后恢复、置前并切回本会话”**。这记录的是 KDE 通知正文的实际点击，不是可见按钮。
- 同次事后 MCP 证据：首个原标签 active、所在窗口 focused、实际主会话为通知目标，Conversation panel 为 null；两个本机页保持两个，未因点击再开页。此条由用户确认与主代理读取的真实 Client/MCP 状态共同支持，不声称评审代理亲自看过桌面。
- 已验证独立新测试页的 URL 会话入口能选中目标并清理参数，但这不等同于“无匹配页时从通知新建”的完整实机验收。受控测试页后已不在本机 DSH 页列表，没有为清理去关闭其它页面。
- **待实机验收**：可见“打开会话”按钮；所有本机 DSH 页关闭后由通知只新建一页；Firefox 完全退出后的冷启动。单元测试已覆盖对应路径，不能代替这些桌面验收。
- 继续按钮／无页分支的用户确认等待超时后，停止后续关页测试，没有代替用户关闭原有页面。
- 正文点击、激活、导航与回执均由 Host 插件自主处理；实际点击期间主代理在等待用户工具反馈，没有逐步发浏览器控制工具代替回跳。

### 0.3.0-rc.4 适配（2026-12-19）

- 旧声明 `engines.dsh: ^0.2.3-alpha.3` 在 DSH 0.3.0-rc.4 下被判定为不兼容并跳过整个 bundle；现改为 `^0.2.3-alpha.3 || ^0.3.0-rc.4`，版本号仍为 0.1.1。
- 对照 `v0.2.3-alpha.4` 至 `v0.3.0-rc.3` 的升级指南，无涉及本插件所用接口的条目。核对 0.3.0-rc.4 源码：`webServer.register`、`notify/send`、`ctx.notify.getConfig()`、`uiWorkspace.openSession`、`sessions.list`、`workspaces.list`、`layout.panelInfo` 与 `dsh.manifestVersion: 1` 的 `bundle`/`client` 字段仍存在且语义一致。
- 验证：`pnpm test` 148/148 通过；插件管理器对 bundle 重新应用返回 `application: applied`，`list_plugins` 显示 `include:kde-notification-links` 为 `active`；`GET /dsh-kde-notification-links/ack` 返回 401（认证路由已注册），说明此前被跳过的 bundle 已恢复加载。
- 本次未做真实 KDE 通知点击验收，正文/按钮点击与窗口置前的端到端结论仍以上文 0.1.1 记录为准。

### 0.4.0-alpha.1 适配（2026-12-26）

- 旧声明 `engines.dsh: ^0.2.3-alpha.3 || ^0.3.0-rc.4` 在 DSH 0.4.0-alpha.1 下被判定为不兼容并跳过整个 bundle；现改为 `^0.2.3-alpha.3 || ^0.3.0-rc.4 || ^0.4.0-alpha.1`，版本号仍为 0.1.1。
- 对照 `v0.3.0-rc.4` 的升级指南，无涉及本插件所用接口的条目。核对 0.4.0-alpha.1 源码：`webServer.register`、`notify/send`、`ctx.notify.getConfig()`、`uiWorkspace.openSession`、`sessions.list`、`workspaces.list`、`layout.panelInfo` 与 `dsh.manifestVersion: 1` 的 `bundle`/`client` 字段仍存在且语义一致。
- 本目录已补上 git 关联：以 GitHub 上游 `VirgilMing/dsh-kde-notification-links` 的 `31bafab`（2026.11.28）为基线，本地 `@local` 0.1.1 变体作为其后的提交；后续可用 `git fetch origin && git rebase origin/main` 同步上游。
- 验证：`node --test tests/*.test.js` 148/148 通过；插件管理器重新组合后该 bundle 有行且无错误，`GET /dsh-kde-notification-links/ack` 返回 401（认证路由已注册）。
- 上游公开发布包专用的 `tests/package-contract.test.js`（断言公开包名、赛历版本、无本机默认值、不覆盖 notify 配置）不适用于本 `@local` 私有变体，已移除；保留 0.1.1 的本地默认值与 notify 去重配置。

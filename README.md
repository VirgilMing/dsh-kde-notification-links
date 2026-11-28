# DSH KDE notification links

[简体中文](README.zh.md) · [Validation and limits](docs/VALIDATION.md) · [MIT license](LICENSE)

A companion to `dsh-notify-plugin` for the **DSH web profile on a local KDE/Wayland desktop**. Click a native KDE notification to reuse the first matching local DSH tab in your configured default Firefox browser, or create one only when none matches, then open the notification’s own conversation.

**This is not a zero-configuration package.** You must configure the default-browser desktop identifier and the actual Firefox executable, and explicitly hand off native delivery from the upstream plugin. It does not start a new browser bridge, publish a browser notification, or require an Agent to issue tools at click time.

## What it does

- Rediscovers Firefox profile, window and tab identities through an existing FoxMCP HTTP connection on each click; it does not save transient numeric IDs.
- Selects the first matching non-private local DSH tab by window ID and tab position. Remote DSH pages, private tabs and local API/asset pages are not navigation targets.
- Reuses an existing matching tab; only creates a tab when none matches. Browser startup is attempted only after verifying the configured default application and that Firefox is stopped.
- Uses DSH’s public Client navigation to select the target conversation, and checks the actual main view and Conversation panel rather than treating a submitted URL as success.
- Uses KWin’s WindowsRunner ActivateAction after checking process/executable ownership and unique window facts. It then observes browser focus independently; it does not globally disable focus-stealing prevention or load KWin scripts.
- Routes both notification-body/default clicks and the visible **打开会话** (Open session) action to the same operation. Dismissing a notification does not navigate, answer a question, approve a tool, or send a message.

## Prerequisites

- Node.js **24 or newer**. CI targets Node 24 and 26.
- DSH declaring compatibility with `^0.2.3-alpha.3`. The integration was tested against that prerelease API; this is not a claim that every later version in the range has been desktop-tested.
- A KDE/Wayland session with the KWin WindowsRunner D-Bus interface, and existing `notify-send`, `gdbus`, `busctl`, `xdg-settings`, `xdg-open` and `pgrep` commands.
- The DSH Host must run as the desktop user and inherit the correct Plasma session environment, particularly `DBUS_SESSION_BUS_ADDRESS`. The Host, Firefox and the loopback FoxMCP service are expected on the same desktop machine.
- An installed and active [btboys/dsh-notify](https://github.com/btboys/dsh-notify) plugin, plus an existing [FoxMCP](https://github.com/ThinkerYzu/foxmcp) HTTP service and connected Firefox extension.
- Permission to query the verified Firefox process executable through `/proc/<pid>/exe`. The plugin rejects unverifiable or ambiguous window ownership instead of guessing.

## Install and configure

The release identifiers are **package version `2026.11.28`** and **GitHub tag `20261128`**. Install the tagged GitHub bundle:

```sh
dsh plugin --profile web add github:VirgilMing/dsh-kde-notification-links#20261128
```

The bundle can load with both browser settings empty, but click navigation remains unconfigured. A click before configuration fails with `CONFIG_REQUIRED` before any browser operation. Supply the required values through DSH’s supported configuration editor or a configuration layer you own, and check the installation/activation result. Follow any explicit restart requirement from DSH. This package does not provide an automatically generated or custom settings page.

### 1. Identify the browser

Read the desktop identifier of the default browser:

```sh
xdg-settings get default-web-browser
```

Set `defaultBrowserDesktop` to that `.desktop` identifier. Set `browserExecutable` to the verified **real Firefox executable** shown for the running browser by `/proc/<pid>/exe`, not to a shell wrapper, launcher script or a guessed command on `PATH`. Keep these settings aligned when the browser installation changes.

`profileName` is a FoxMCP profile name, not evidence of a Firefox edition or executable. An empty value selects only a single connected profile. Configure a name explicitly when multiple profiles are connected; duplicate names are rejected. Ensure the selected FoxMCP profile belongs to the configured default browser.

### 2. Configure only this plugin’s row

This example describes **this package’s row only**. Replace both uppercase/path placeholders before applying it through your supported DSH configuration workflow:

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

| Setting | Default | Meaning |
| --- | --- | --- |
| `defaultBrowserDesktop` | Empty; **required** | Verified default-browser `.desktop` identifier. |
| `browserExecutable` | Empty; **required** | Absolute real Firefox executable used to verify native window ownership. |
| `profileName` | Empty | Select the unique connected profile, or an explicit unique name. |
| `mcpUrl` | `http://127.0.0.1:3000/mcp` | Existing local FoxMCP HTTP endpoint; no service is started. |
| `baseUrl` | `http://127.0.0.1:3080/` | Local DSH application URL; matching preserves the protocol, port and application path. |
| `timeoutMs` | `12000` | Per-activation processing deadline; clicks are serialized, so queue waiting is separate. |
| `maxPending` | `24` | Maximum simultaneously owned native notifications. |
| `sound` | `true` | Allow normal notification sound, subject to desktop policy. |

Only supported loopback URLs are accepted. `127.0.0.1` and `localhost` can match as local aliases with the same protocol, port and application path. Ordinary configuration fields restart this plugin when changed; they are not volatile live settings.

### 3. Hand off native delivery safely

This public bundle **only inserts its own row**. It does not override or rewrite the upstream `notify` configuration. Using the upstream plugin’s supported configuration mechanism, turn off only its ordinary `channels.system.enabled` channel while preserving its current event filters, prefixes, other channels and credentials.

**Do not replace the entire upstream raw configuration with a snippet containing only `system.enabled: false`.** DSH configuration overrides can replace a whole configuration object rather than deep-merge it. If the upstream settings surface is unavailable, resolve the supported configuration workflow first; do not guess a destructive patch.

If the upstream ordinary system channel is still enabled, this companion skips its own delivery and logs a warning to avoid duplicate notifications. It consumes the upstream `notify/send` stream; it does not invent a second event detector for events that upstream does not emit.

Do not enable this public package and a machine-specific/local companion that takes over the same native channel at the same time. Publication preparation does not replace an existing personal installation.

## Safety and lifecycle

- Native delivery and click handling belong to the DSH Host. An Agent need not be present to drive the browser.
- Same-origin Client messages are restricted to view navigation/status. They cannot answer, approve, execute an arbitrary URL or issue a generic RPC.
- Generated navigation URLs carry a bounded, revocable nonce and deadline. The Client verifies liveness before opening, confirms the actual selected conversation, and clears owned parameters on success or failure to prevent expired-link replay after a refresh.
- Browser navigation can succeed before window activation fails. Such partial failures are reported as window/focus failures rather than falsely claiming the conversation could not be opened.
- Only the latest notification per conversation is retained. By default there are at most 24 pending native notifications, with a maximum lifetime of four hours. Messages without a valid conversation identity have no navigation action.
- Disabling/unloading the companion closes its owned waiting notifications/helpers and cancels pending browser work. Old actions are not guaranteed to survive a Host restart.
- The companion does not re-enable the upstream ordinary system channel when disabled: the public bundle never owned that configuration. If reverting, restore it explicitly through the upstream supported mechanism without losing other fields.

## Validation and limitations

See [validation provenance and the desktop acceptance checklist](docs/VALIDATION.md). The personal prototype had 148 passing isolated regressions, and body-click/Wayland/first-tab behavior was checked through user feedback and MCP observations. The user subsequently reported the button and no-local-tab cases as provisionally passing, and confirmed the fully exited Firefox cold-start case as passing. These reports are not a new independent end-to-end run of this parameterized public release.

The release copy has not replaced the personal installation. Multi-window/multi-monitor layouts have not been broadly desktop-tested; ambiguous targets fail closed. FoxMCP/extension availability and optional per-origin script permission remain prerequisites. URL fallback reuses the same tab but may refresh it.

## Development

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm test
npm pack --dry-run --ignore-scripts
```

The CI workflow performs these checks on Node 24/26. It does not schedule work, publish to npm, create GitHub releases or imply official marketplace inclusion.

## License

[MIT](LICENSE), copyright 2026 Virgil Ming. Third-party dependencies retain their respective licenses.

# Validation provenance and acceptance limits

[English README](../README.md) · [中文说明](../README.zh.md)

Release identity: package `2026.11.28`, GitHub tag `20261128`. This document separates the machine-specific prototype’s historical evidence from validation of the parameterized public package.

## What the evidence supports

| Layer or scenario | Evidence | Boundary |
| --- | --- | --- |
| Personal prototype 0.1.1 core regressions | 148 isolated tests passed before the publication refactor. | Mocks and service/transport seams are not desktop visual proof. They do not establish that the renamed/configurable release has independently passed every scenario. |
| Parameterized public package regressions | 164 isolated tests passed after the publication refactor, including public identity, no upstream config override, schema bootstrap and missing-configuration guards. | This is the release copy’s own suite, not a new desktop visual acceptance run. |
| Native body click, first matching local tab, target conversation | Earlier user acceptance plus MCP/Client observations: the existing first tab became active, the requested main conversation and Conversation panel were selected, and tab count did not grow. | Verified in a particular KDE/Wayland setup, not a cross-distribution or multi-monitor test matrix. |
| Minimized Firefox restoration and foreground placement | Earlier user acceptance after the compositor-side activation repair, with browser focus observations. | A successful MCP focus request or KWin Run reply alone is not considered proof. The publication session did not independently repeat this desktop interaction. |
| Visible Open session button | The user subsequently reported this as provisionally passing. | User feedback, not a fresh independent run of the release copy. |
| No matching local DSH tab: create one page | The user subsequently reported this as provisionally passing. | User feedback; distinguish it from the separate controlled test of the new-page URL navigation consumer. |
| Firefox fully exited: cold startup | The user subsequently explicitly confirmed this case as passing. | This is actual user feedback, not a claim of only mock coverage, and not an independent desktop re-test of the public release. |
| Timeouts, cancellation, stale URL replay, ownership ambiguity and cleanup | Covered by the prototype’s isolated regressions and code review. | Do not describe every failure path as hardware/desktop-tested. |

No personal conversation title, real session/window identifier, process identifier, login information, machine-specific path or raw interaction transcript is included here.

## Public release refactor status

- The public copy removes local naming and machine defaults, requires explicit browser desktop/executable configuration, and inserts only its own plugin row.
- Empty browser settings are a supported bootstrap state: the package can load, but a click must fail with `CONFIG_REQUIRED` before touching the browser until configuration is complete.
- It does not migrate or replace the existing personal installation. The release copy was not installed into that running profile for the publication preparation.
- Publication preparation ran the release copy’s own 164-test suite and inspected the actual 15-entry package dry run. Future changes must repeat both checks; historical prototype counts are not substituted for release validation.
- The CI definition checks Node 24/26, frozen dependency installation without install scripts, tests and an npm package dry run. A workflow definition is not evidence that a remote CI run has already succeeded.
- GitHub installation is documented for the authorized tag. This is not an npm publication or an official DSH marketplace listing.

## Controlled desktop acceptance checklist

Before testing, verify the prerequisites and required settings in the README. Do not enable both a private/local takeover companion and this package.

1. **Baseline:** confirm Host activation, the Client bridge, the configured default desktop identifier, actual browser executable, connected profile and existing local DSH tabs. Do not store transient numeric IDs as configuration.
2. **Existing first tab:** with at least two matching local pages, put a different conversation in the first page. Click a notification for a known target. Verify that the first page is reused, the target main conversation is selected, the Conversation panel is active, and no extra local DSH page appears.
3. **Native body and button:** test both body/default action and visible Open session action. Test from a minimized browser and a different application; obtain user confirmation of actual foreground placement rather than relying only on an RPC reply.
4. **No local page:** save unsent text first. With the user’s explicit agreement, close only the applicable local DSH pages, leave remote/unrelated pages alone, and click the notification. Verify one new matching page and the exact target conversation.
5. **Cold startup:** separately verify a completely exited Firefox with the configured default application, extension reconnection and the target page. Do not silently open a new instance to hide a disconnected running browser.
6. **Failure and expiry:** use controlled unavailable/archived targets or expired activation data. Verify visible partial/full failure and that late catalog/probe results or a refreshed failed URL do not navigate afterward.
7. **Cleanup:** dismiss notifications without navigating; disable/unload the plugin and verify its owned helpers and pending work are removed. Clean up only explicitly owned test pages after checking for unsent text.

Record the version, environment, scenario, evidence source, outcome and any skipped item. Do not broaden a user report into a claim that another observer directly saw the desktop.

## Known coverage boundaries

- The DSH prerelease API declaration is based on the tested `0.2.3-alpha.3` interface; compatibility must be rechecked on upgrades.
- KDE/Wayland behavior depends on session environment, KWin APIs and actual window facts. Multi-window, overlapping-title and multi-monitor layouts have not been broadly desktop-tested.
- Ambiguous, private, remote, wrong-executable or changed targets are rejected rather than guessed. There is no global focus-prevention override or injected KWin script.
- FoxMCP must already run and the intended Firefox extension must be connected. Script permissions may require user approval; same-tab URL fallback still needs a live Client confirmation.
- Native notifications are bounded by the configured pending limit and a four-hour lifetime. Old notification actions do not promise continuity across Host restart.
- A browser view may already have changed before foreground activation fails. Feedback must preserve that distinction.

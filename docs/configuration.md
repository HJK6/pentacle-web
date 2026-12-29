# Web host settings

Use [Start a local host](../README.md#start-a-local-host) for the descriptor,
private profile and separate credentials. The new host accepts a data-only
profile under `--config` or `PENTACLE_DESKTOP_CONFIG`. It refuses mixed
sources and does not execute a profile as JavaScript. For a daemon installed
with the guided path, use the Web revision named in its `releases/web.commit`.

## Browser connections

Keep WebSocket subprotocol forwarding enabled for `/cc`. The guided Web
descriptor supports one allowed login. Hosts embedded with multiple
logins use `pentacle-page-v1` for pages and `pentacle-check-v1` for brief
identity checks. Save drafts and pictures before restarting the host.
The page checks its login on reconnect, return to focus and before sending.
An idle visible page detects a change at the next check. The original login
keeps its drafts while the page is open. Its tag expires on restart.

## Hosts and identity

When multiple machines are known, the chat header identifies the host.
Use the daemon’s actual host IDs and configure a terminal transport for
each remote machine. A display label alone does not make a host reachable.

| Key | Type and default | Effect |
| --- | --- | --- |
| `hostNames` | Object of host ID → string; omitted | Explicit display labels; otherwise uppercase the first character of the resolved identity. Remaining case and hyphens are preserved. Explicit labels are trimmed but retain case. |
| `hostColors` | Object of host ID → colour token; omitted | Explicit colour; otherwise choose by roster index from `forest-green`, `royal-blue`, `red`, `orange`, wrapping after four hosts. |
| `localHostId` | String; `chatStream.hostMap.local`, then `chatStream.localHost`, then `local` | Local presentation/microphone identity. It does not change the terminal transport. |
| `chatStream.hosts` | String array; `['local']` | Ordered browser host roster; order controls default colours. Use unique, nonempty IDs. |
| `chatStream.localHost` | String; `local` | Local terminal identity, also the fallback local presentation identity. |
| `chatStream.hostMap` | Object of client ID → daemon ID; `{}` | Exact routing aliases. Example: `{local: 'laptop', remote: 'workstation'}`. Overrides inference from the local identity. |

`local` is an alias: with roster `['local','workstation']` and localHost
`laptop`, its label/badge are Laptop/L. The resolved identity need not occupy a
second roster entry. For labels and colours, a mapping under the client ID
takes priority over one under its resolved identity. `localHostId` takes
priority for the local display/mic identity; `hostMap` takes priority for
routing. Reverse routing searches the configured roster for an exact mapped
identity. Names are never matched by substring. An empty identity falls back
to `local`; an unlisted identity uses the first palette colour.

Supported colour tokens are `forest-green`, `royal-blue`, `red`, `orange`,
`green`, `blue`, `purple`, `yellow`, and `cyan`. Unsupported tokens use the
indexed default. Keeping roster order stable keeps default colours stable;
use explicit maps when colours should survive reordering.

Chat header ornaments follow the configured host colour independently of its
label: green selects the djinni, blue/cyan the mage, red/yellow the sun, and
orange/purple the flower. Renaming a host preserves its ornament.

## Connection and terminal transport

| Key | Type and default | Effect |
| --- | --- | --- |
| `chatStream` | Object; example values below | Connection, authentication, subscription and host settings. The profile requires a daemon URL. |
| `chatStream.url` | String; example `ws://127.0.0.1:7791` | Daemon WebSocket endpoint. |
| `chatStream.tokenPath` | Required absolute path | Match the descriptor’s `credential` path exactly. Keep the browser login separate. |
| `chatStream.token` | Refused | Store the daemon credential in a separate file. |
| `chatStream.recentLimit` | Number; host defaults to 500, caps at 500; renderer defaults to 5000 when omitted | Retained recent event limits. Use a positive integer; configure 500 for consistent host buffers. |
| `chatStream.heartbeatMs` | Number; 30000 | Socket heartbeat interval, clamped to 5000–120000 ms. Nonfinite input uses 30000. |
| `chatStream.openedByLocal` | Boolean; false | When true and hostMap.local exists, subscribe only to sessions opened by that identity. |
| `chatStream.snapshot` | Boolean; true | Set false to omit the initial snapshot. Normal web setup should retain true. |
| `chatStream.accountLabels` | Object of provider → account alias → display label; `{}` | Private presentation labels for healthy account options. Example: `{codex: {primary: 'operator', secondary: 'collaborator'}}`. An email value displays its local-part; omitted labels use the alias. The host default is preselected without an extra option. Display labels never change account identity or host defaults. |
| `tmux` | String; `tmux` | Local non-WSL tmux executable. |
| `hosts` | Object of host ID → transport object; `{}` | SSH terminal transports for nonlocal IDs. Each entry has `host` (required string), `user` (local OS username), `port` (22), `tmux` (literal `tmux`). |
| `remote` | Transport object; absent | Legacy transport for the literal ID `remote`, also the client-mode marker. Fields match a hosts entry. |
| `localWsl` | Object; absent | Windows only: attach the local terminal inside a WSL distribution. `distro` (required) names the distribution, `user` the WSL account (omit for the distribution default), `tmux` the tmux executable inside it (default `tmux`). Every local tmux command runs as `wsl.exe -d <distro> [-u <user>] -- /bin/bash -lc '<tmux ...>'`. |

The web host attaches terminals locally when the selected ID is `local` or
equals chatStream.localHost. Other IDs need an entry in `hosts`, `remote`
for that literal alias, or `peers[]`. Explicit `hosts` entries take precedence
over peers. Peer entries require `id`, `host` and `user`; `local`, `remote`,
incomplete and repeated peer IDs are skipped. Their port defaults to 22 and
tmux to `tmux`. Host labels and `localHostId` do not alter this decision.
On Windows, where the daemon and tmux usually live in WSL, set `localWsl.distro`
so those local attachments run inside that distribution; without it, the web host runs
the `tmux` executable on the Windows host directly.
The daemon owns session creation, provider executables, working directories,
provider models and effort. See [daemon setup](https://github.com/HJK6/pentacle/blob/main/services/chat-stream-v2/README.md).

## Features, microphone and metrics

| Key | Type and default | Effect |
| --- | --- | --- |
| `features` | Object; example flags below | Defaults before saved Settings overrides. |
| `features.chatUi` | Legacy, ignored | Web always requests the configured assistant. The daemon decides whether to include it. |
| `features.inputBar` | Boolean; example true | Retained compatibility flag; currently unused. |
| `features.usage` | Legacy, ignored | Web always subscribes to available usage updates. The daemon needs a configured limits collector to supply fresh data. |
| `features.dashboards` | Boolean; false | Dashboard/widgets controls; actual backends require external adapters. |
| `dashboards` | Object; absent | Dashboard view settings below. A host's `publicConfig` never sends `catalogRoot` to the renderer. |
| `dashboards.catalogSpecId` | String; absent | Spec id under which the operator published the `dashboard-catalog` asset (`asset_id` `dashboard-catalog`). Unset = no catalog: the dashboards view shows only built-ins and makes no catalog call. Not secret; keep your own value in local configuration. See [Dashboards view](https://github.com/HJK6/pentacle/blob/main/docs/dashboards_view.md#runtime-catalog). |
| `dashboards.catalogRoot` | Required directory | Absolute, readable root of the private catalog. |
| `dashboards.designLibraryRoot` | Required directory | Absolute, readable Design library root. Neither root may contain host configuration or credentials. |
| `dashboards.hidden` | String array; `[]` | Hide exact dashboard IDs, taking precedence over `showRetired`. |
| `dashboards.showRetired` | Boolean; `false` | List registered retired boards after active boards. |
| `dashboards.modeler3d.url` | String; absent | Absolute HTTP(S) viewer URL without embedded credentials. No default host; keep it in private local configuration. See [Dashboards view](https://github.com/HJK6/pentacle/blob/main/docs/dashboards_view.md) for states, sandbox limits and compatibility checks. |
| `features.mic` | Boolean; false | Allow the host to contact the configured microphone service. Browser recording uses device permissions. |
| `features.sourceTags` | Boolean; false | Host tags on sessions. Reload after changing. |
| `features.showTurnDuration` | Legacy, ignored | Chat shows elapsed time when a completed turn includes it. Raw terminal dividers stay hidden. |
| `features.assistantRole` | String; absent or empty | Private opt-in for a daemon session with exactly this existing `role`. That row pins first and cannot be deleted in the browser. Public examples leave it off; do not commit a private role value. |
| `features.rawTmux` | Boolean; example false | Retained compatibility flag; currently unused. |
| `mic` | Object; absent | Optional microphone settings below. |
| `micServerUrl` | String; `http://127.0.0.1:7780` | Mic HTTP endpoint unless useStreamHost is enabled. |
| `mic.useStreamHost` | Boolean; false | Derive `http://<chatStream.url hostname>:7780`. Missing/invalid chatStream URL falls back to micServerUrl. |
| `mic.alwaysOnEnabled` | Boolean; false | Compatibility setting for clients with room microphone controls. |
| `mic.autoSpawn` | Boolean; legacy compatibility input | Does not configure the web host's explicit microphone recovery action. |
| `mic.startCommand` | Object; absent | Optional host-owned recovery command: absolute `file` path and string-array `args`. Requires `features.mic` and local mic mode (`useStreamHost` false). The host runs it only on a recovery request, with a 75-second timeout and readiness proof; it is stripped from browser configuration. |
| `wakeWord` | String; absent | Display hint for compatible clients. The service owns wake detection. |
| `machineStats` | Object; absent, ignored | Accepted compatibility key for old overlays. No fields in this object configure web stats. |

The [optional microphone service](https://github.com/HJK6/pentacle/blob/main/mic-server/README.md) runs separately.
Keep `features.mic: false` until the intended service is ready.
Set its URL (or useStreamHost), verify its `/status` response, then enable mic.
For a hosted web profile, explicitly set `micServerUrl` to the endpoint reachable
**from the web server**. A service on that same host uses
`http://127.0.0.1:7780`; this is server loopback, not the browser viewer’s host.
The browser sends allow-listed mic operations through its authenticated,
same-origin WebSocket (`cc.micRequest`), so HTTPS viewers do not contact an HTTP
backend directly. This controls the server’s hardware microphone; it does not
enable browser audio capture. Keep `features.mic: false` if no service is operated. The request caller follows localHostId → hostMap.local →
chatStream.localHost → local; it never guesses from your OS hostname.

Machine-stat cards render the `hosts` payload in daemon `hosts.stats` frames and are
hidden when none exists. Usage values come from the daemon limits collector;
enabling a flag does not install that collector. With a valid retained limits
pair, collector errors keep the previous numeric values visible and show an
error message above the cards. A successful refresh clears the error. Missing
values remain dashes; a malformed limits/health pair cannot overwrite the last
valid pair. The browser displays diagnostic text as plain text, capped at 500
characters. See [limits health contract](https://github.com/HJK6/pentacle/blob/main/docs/desktop_config.md#limits-health-contract).

## Other configuration inputs

| Key | Type and default | Effect |
| --- | --- | --- |
| `appName` | String; example `Pentacle` | Browser document title. Keep it present in a custom overlay. |
| `appId` | String; example `com.pentacle.app` | Accepted compatibility metadata; no web runtime effect. |
| `agents` | Object keyed by provider; example claude/codex labels | Provider menu labels and optional initial text. Each entry accepts `label` (provider label), `startupMessage` (absent), `startupDelayMs` (1500). A configured startupMessage is sent after a new session attaches. |
| `dark` | Theme object; bundled example | Retained theme input, backfilled as an object when missing. Public renderer appearance is controlled by Settings/CSS; this object does not override its palette. |
| `terminal` | Xterm theme object; bundled example | Terminal colours. Recognized fields: background, foreground, cursor, cursorAccent, selectionBackground; black/red/green/yellow/blue/magenta/cyan/white and their bright-prefixed counterparts. Exact bundled hex defaults are in the example. Missing objects are backfilled; partial objects are not deep-merged. |
| `artifactDirs` | String array; absent | Accepted compatibility key; no artifact-directory scanner is wired into the web host. |
| `repoRoots` | String array; absent | Accepted compatibility key; no repository artifact scanner is wired into the web host. |
| `dashboardHub` | Object; absent | The browser bridge exposes it to optional dashboard adapters when `url` (string) is set. No bundled hub is started. Additional adapter-owned fields pass through. |

The Web host uses `hosts`, `remote`, `peers`, `tmux` and `localWsl` through
`main/execution_host.js`. Set host routing in the private profile. The host
returns a limited set of presentation and transport settings to the browser.
Keep credentials, private modules and release settings outside asset roots.

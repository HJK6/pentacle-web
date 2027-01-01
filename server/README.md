# Pentacle Web host

[Start the host](../README.md#start-a-local-host) from this checkout.
Follow [Local Threads](../README.md#local-threads). Every browser signed in to
local Web has Threads. There is nothing to pair.
Review [browser connections](../docs/configuration.md#browser-connections)
before changing the proxy or restarting a shared host.

## HTTP

| Route | Purpose |
|---|---|
| `/` | `renderer/dist/web/next/index.html` with the computed config injected as `window.__PENTACLE_CONFIG__` |
| `/api/config` | the same computed config as JSON — byte-identical to what `window.cc.getConfig()` returns |
| `/api/health` | connection count plus the frozen served build SHA/id and daemon schema/protocol compatibility identity |
| `/login` | GET the token form, POST the token to mint the auth cookie — present only in token auth; `404` with Tailscale identity |
| `/dashboards/private/<catalog_version>/<path>` | a private dashboard file listed in `<dashboards.catalogRoot>/<catalog_version>/catalog.json`, served after auth only if beneath that version directory and matching its sha256; otherwise `404` (`server/private_dashboards.js`, [Dashboards view](https://github.com/HJK6/pentacle/blob/main/docs/dashboards_view.md#runtime-catalog)) |
| `/api/chat/video` | GET the size limit and upload availability. Web uploads are disabled for playback-only releases. |
| `/api/chat/video/<id>` | GET and HEAD a film, with byte ranges. `?download=1` names the file. `410` when it is no longer stored, `503` when it cannot be read right now. For anyone but the operator both routes are `404` |
| everything else | app files under `/next/`, icons under `/assets/`, the manifest and build metadata. Unknown paths return 404 |

`GET /` answers `503` with a build hint when the bundle is missing. With token login, an unauthenticated GET navigation is `302`-redirected to `/login` and an
unauthenticated `/api/*` call is `401`; `/login` is the only open surface. With
Tailscale identity there is no open surface: every unauthenticated request is
`401` `{"error":"tailnet identity required"}`, navigations included.

## Websocket protocol (`/cc`)

JSON, one message per frame. One socket per browser tab.

```jsonc
// browser → host
{ "id": 7, "method": "pty:create", "args": [0, "sess", "local", 80, 24] }
// host → browser
{ "id": 7, "ok": true,  "result": "%12" }
{ "id": 7, "ok": false, "error": { "code": "handler_error", "message": "…" } }
// host → browser, unsolicited
{ "event": "pty:data", "args": [0, "…"] }
```

`method` is a channel name from the shared definitions in
[`main/cc_handlers.js`](../main/cc_handlers.js), collected into a dispatch table.
`renderer/web_cc.js` uses the corresponding call or fire-and-forget mode:

- **invoke** channels answer exactly once, with `ok: true` and a `result` (a
  handler returning nothing answers `null`), or `ok: false` and an `error`.
- **send** channels (`pty:write`, `pty:resize`, `pty:scroll`, `pty:tmux-send`,
  `pty:exit-copy-mode`, `perf-telemetry:record`, `context-menu`) are
  fire-and-forget and are **never** answered — including when the handler
  throws.

Error codes: `bad_request` (unparseable frame or no `method`),
`unknown_method`, `web_local`, `web_unsupported`, `handler_error`. A refusal
obeys the same contract as a dispatch: a refused **send** channel is answered
with silence, never an unsolicited error frame.

### Push routing

Each connection gets its own `event.sender` interface for handler routing. `main/terminal_adapter.js` keys its slots by
`event.sender.id` and pushes `pty:data` / `pty:exit` through
`event.sender.send`, which means one tab's terminals and output can never reach
another's — no slot bookkeeping lives in the bridge. Closing a socket fires the
adapter's `destroyed` hook, the same signal a closing window gives, so a reload
cannot leak attachments; the tmux session itself is untouched.

For a Home publication, the host keeps an ordinary chat row in its shared
cache. The bridge checks each browser's current thread scope before sending
the marked publication with its private thread name and optional quote.
Other browsers receive the ordinary row. Origin changes and thread-only
updates also require a current authorized reader.

Only the requesting tab receives a history page. A browser that asks for
`includeThreadOrigins` and `atomicThreadOrigins` receives ordinary `events`
and authorized `originEvents` in one response after a second scope check.
An older browser still receives its ordinary page as a separate push.

### Slow links

Socket messages from 1 KB up are compressed for browsers that offer it, with no state kept
between messages. The page's scripts and styles are sent compressed with an `ETag`: the
browser still asks on every load, and an unchanged file is answered with 304.

### Reconnect after a host restart

[The browser bridge](../renderer/web_cc.js) signals disconnect and reconnect
to [the workspace](../renderer/next/entry.js). The workspace marks the lane
inventory stale and pauses history reads on disconnect. When `/cc` reopens,
it requests a fresh snapshot and refreshes notifications. A snapshot from an
older connection is ignored. The store checks unresolved sends against the
current connection before marking recovery complete.

See [chat history](../docs/workspace.md#chat-history-and-message-formatting)
for retry behavior. Terminal attachments belong to a connection. The host
limits each connection to eight concurrent PTYs. Recreating an owned slot
replaces the previous attachment.

Host resolution covers `local`, `remote` (`config.remote`), an explicit
`config.hosts` map, **and `config.peers`** — each peer becomes an SSH target
keyed by its id, so a `peers` profile (e.g. workstation) is attachable in the
browser. Live attachment to a production peer session needs separate resource
authority; the owned gate uses disposable fixtures.

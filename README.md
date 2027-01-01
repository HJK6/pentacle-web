# Pentacle Web

The browser app and its Node host serve chat, terminals, dashboards and reports at `/`. Existing links to `/next` and `/next/` redirect to the root with their query intact. The host connects to a separately installed [Pentacle daemon](https://github.com/HJK6/pentacle#quick-start) and exposes the authenticated `/cc` bridge to the browser.

## Install or update with Pentacle

For a new installation, follow [Quick start](https://github.com/HJK6/pentacle#quick-start).
It installs the matching Web version. If you already run Pentacle,
[update the daemon and Web together](https://github.com/HJK6/pentacle/blob/main/UPGRADE.md).
With an older daemon, a goal can look unstarted while its items are in
progress, and checklist details can be missing.

After signing in, [check progress in Atlas](docs/workspace.md#check-progress-in-atlas)
or open [Thread options](docs/workspace.md#use-thread-options) to rename
a discussion or close it.

## Build

Use Node 22.18 or later in the Node 22 series, npm, Python 3.13, native build tools and tmux. A clean web checkout builds on its own.

```sh
npm ci
npm run build:web
node scripts/verify-build.cjs "$(git rev-parse HEAD)"
```

The verifier prints the release commit, build ID and asset hashes. For an exported source archive, write its full web commit plus a newline to `build-sha.txt` at the archive root before building. Install dependencies on the target platform so the native terminal helper can run. Generated output lives in `renderer/dist/web`.

## Start a local host

Use a dedicated account and a trusted daemon. A signed-in user can access files and terminal sessions as the host account. Create a private directory outside the checkout with mode `0700`. Use absolute, resolved paths and separate regular files owned by your account with mode `0600`. Put a random web login secret in `login.token` and the matching daemon credential in a **different** file, `desktop.token`. Keep both away from asset directories. Create separate catalog and Design directories, which can initially be empty.

Adapt this example for `host.json`.

```json
{
  "bind": "127.0.0.1",
  "port": 7795,
  "identity": "token",
  "origin": "http://127.0.0.1:7795",
  "token_file": "/private/example/login.token",
  "credential": "/private/example/desktop.token",
  "profile": "/private/example/profile.js"
}
```

With `identity` set to `token`, leave `origin` out or keep it equal to `http://<bind>:<port>`. The profile is a single literal assignment containing strict JSON. The host parses it as data. Match the daemon URL, host identity and credential path to your installation.

```js
module.exports = {
  "chatStream": {
    "url": "ws://127.0.0.1:7791",
    "tokenPath": "/private/example/desktop.token",
    "hosts": ["local"],
    "localHost": "local"
  },
  "dashboards": {
    "catalogRoot": "/private/example/catalog",
    "designLibraryRoot": "/private/example/design"
  }
};
```

```sh
node server --validate-desktop-config --config /private/example/host.json
node server --config /private/example/host.json
```

Open the configured origin and enter the web login secret. Alternatively set `PENTACLE_DESKTOP_CONFIG` to the descriptor path and run `npm start`, which rebuilds before starting. Select exactly one configuration source. The commented [settings reference](pentacle.config.example.js) documents optional fields.

For access from another device, use [Tailscale Serve](#threads-on-another-device).
Keep private modules, catalogs and board data external. Check [release and rollback](docs/release.md) before changing a running service.

See [Web host settings](docs/configuration.md) for optional fields and [the workspace guide](docs/workspace.md) for browser controls.

## Threads on another device

Use [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) on a trusted host.
Serve identifies the device's Tailscale user. Anyone using that device can act
as that user. Any local program that can reach the backend can supply identity
headers and act as the operator, including in Threads. Keep the backend private
on `127.0.0.1` and use only trusted accounts and software on this host.

1. Use the same build, private profile and daemon credential as in [local setup](#start-a-local-host).
   In `host.json` keep `bind`, `port`, `profile` and `credential`. Remove `token_file`.
   Set `identity` to `tailscale` and `origin` to your bare Serve HTTPS origin,
   for example `https://web.example-tailnet.ts.net`. Set `allowed_login` and
   `operator_login` to the same exact Tailscale login. Only grant this to the owner.
2. Validate and start Web as above. Point Serve at `http://127.0.0.1:7795`
   (adjust the port if needed). Use a private tailnet. Web refuses requests
   marked by Funnel. A tagged device without a user login cannot sign in.
3. Open the HTTPS address on another trusted device signed in to that login.
   Choose **Threads**. Open a thread, reply and reopen it. There is no separate
   setup for Threads. A different login is denied. Without `operator_login`
   the allowed login can open Web but cannot use Threads.

The start log has a line `[desktop] Threads default` for a new profile or
`[desktop] Threads managed` for an existing managed binding. If it says
`Threads unavailable`, check the
private directory and [release guide](docs/release.md). Each browser saves its
own drafts. In default mode the profile's absolute filename, origin, login
and daemon endpoint select storage. Edits and restarts keep it. Changing any
of those four values leaves drafts behind. Restoring the values can bring
the drafts back without sending them. Save important drafts before moving.

Web has no Tailscale sign-out. Remove a lost device from Tailscale. To withdraw
operator access, change the configuration and restart Web. Clear site data
before sharing a browser. Removing access cannot recall local copies.

## Local Threads

Every browser signed in to local Web can use Threads. Start Web with the
[local setup](#start-a-local-host). Open the configured
`http://127.0.0.1:<port>` address and sign in with the Web login secret.
Choose **Threads**. No terminal confirmation is needed, including after
an update. A second signed-in browser can read and change the same threads,
use ordinary chat, open linked files and work in available terminals.
Each browser profile keeps its own drafts.

Use a private account and trusted browser profile. Local Threads requires
a direct connection to `127.0.0.1` with the exact Web origin, a private
profile outside the app and a current v2 operator credential for the local
daemon at `ws://127.0.0.1:<port>`. If Threads is unavailable, check those
settings and the connection to the daemon. If **New thread** is unavailable,
check the [thread settings](https://github.com/HJK6/pentacle/blob/main/docs/thread-ledger.md).

Keep other services on this computer trusted. [Cookies are shared across
ports](https://www.rfc-editor.org/rfc/rfc6265#section-8.5). Another server
you open at `127.0.0.1` in the same browser may receive the Web login cookie.
A [same-port SSH tunnel](https://man.openbsd.org/ssh#L) can look like a direct
connection. Do not expose this port or share a signed-in browser.

### Updating a previously paired browser

Keep the original private profile directory, daemon credential, address
and browser profile. Web checks the old browser key automatically to recover
its saved drafts. Other browsers get independent storage. A damaged or
untrusted binding makes local Threads unavailable. Restore the original
private files before trying again.
If you changed the port or daemon credential, restore the old settings to
save your drafts or use `unpair` below to retire the old binding.

To retire the old draft binding, finish or save those drafts first. Type
`unpair` in the foreground terminal running Web on the host. This removes
the old binding and clears that storage in connected browsers using it.
Offline copies may remain. Clear site data before handing over a device.
**Web access stays active.** To withdraw access, change the Web login
secret and restart Web. Tailscale has separate access and draft storage.

## Development

See [source ownership and tests](IMPORT.md) for pinned fixtures, browser journeys and CI. For a different client, use the [public daemon protocol](https://github.com/HJK6/pentacle/blob/main/docs/chat_protocol.md#independent-client-walkthrough) and [Python example](https://github.com/HJK6/pentacle/blob/main/services/chat-stream-v2/tools/independent_client_example.py).

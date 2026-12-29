# Pentacle Web

The browser app and its Node host serve chat, terminals, dashboards and reports at `/`. Existing links to `/next` and `/next/` redirect to the root with their query intact. The host connects to a separately installed [Pentacle daemon](https://github.com/HJK6/pentacle#quick-start) and exposes the authenticated `/cc` bridge to the browser.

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

The profile is a single literal assignment containing strict JSON. The host parses it as data. Match the daemon URL, host identity and credential path to your installation.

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

The start log says `Threads default` for a new profile or `Threads managed`
for an existing managed binding. If it says `Threads unavailable`, check the
private directory and [release guide](docs/release.md). Each browser saves its
own drafts. In default mode the profile's absolute filename, origin, login
and daemon endpoint select storage. Edits and restarts keep it. Changing any
of those four values leaves drafts behind. Restoring the values can bring
the drafts back without sending them. Save important drafts before moving.

Web has no Tailscale sign-out. Remove a lost device from Tailscale. To withdraw
operator access, change the configuration and restart Web. Clear site data
before sharing a browser. Removing access cannot recall local copies.

## Local Threads

Use the [local setup](#start-a-local-host) on a private account with a trusted
browser profile. Start Web in a foreground terminal on the machine itself.
Open **Threads** at the printed `http://127.0.0.1:<port>` address. Enter
`pair` followed by the entire 32-character ID from that browser in the Web
terminal. Only confirm an ID you can see in your own browser. It expires in
two minutes. Once the terminal says `[web] Threads paired`, reopen **Threads**.
If **New thread** is unavailable, check the operator connection and the existing
[thread settings](https://github.com/HJK6/pentacle/blob/main/docs/thread-ledger.md).

The browser stores a non-exportable signing key in IndexedDB. Web saves a
single public binding and random draft namespace beside the private profile.
Each new connection proves possession again. A background Web host may reuse
the binding. Run it in the foreground for initial pairing or removal. Agent
sessions, terminal multiplexers, remote shells and browser terminals cannot
confirm a pairing. The Web host then says so in its output when you open
**Threads**. Stop it and start it in a terminal window on the machine itself.
A paired browser keeps working with a host that runs in tmux. Avoid terminal sharing and remote desktop access.

To change browsers, finish any pending drafts, then type `unpair` in the
local Web terminal. This closes the paired connections. Reload Web before
pairing again. The next pairing uses fresh draft storage.
`unpair` also removes everything the pairing wrote and saved in each connected browser:
drafts and unsent messages. A lost connection or a credential that stops working
removes nothing. A browser that is closed or offline at that moment keeps its copy.
So does a page that reconnected while the service was away: it has not proved its
pairing again, so `unpair` does not reach it.
Clear its site data for this address. What was already shown cannot be recalled.
Changing installation, endpoint or operator
credential also prevents access to the old drafts. Keep the profile and its
private directory intact across upgrades.

Local pairing requires a direct loopback connection on `127.0.0.1`, a
canonical profile outside the checkout in an owner-only directory (0700),
and an explicit private v2 credential (0600) for the local daemon at
`ws://127.0.0.1:<port>`. A Web login token still controls access when
configured. It cannot grant Threads access on its own. Tailscale has separate draft storage.

Pairing protects the Threads interface and its draft storage. Ordinary
chat, search, history, notices and files retain their existing permissions
and may show the same messages. Only give Web access to trusted users.
Anyone who controls the host account or code served from the same origin
can act with its privileges.

## Development

See [source ownership and tests](IMPORT.md) for pinned fixtures, browser journeys and CI. For a different client, use the [public daemon protocol](https://github.com/HJK6/pentacle/blob/main/docs/chat_protocol.md#independent-client-walkthrough) and [Python example](https://github.com/HJK6/pentacle/blob/main/services/chat-stream-v2/tools/independent_client_example.py).

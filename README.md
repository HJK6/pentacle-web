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

For an existing trusted Tailscale proxy, keep the host on loopback. The proxy must authenticate the viewer, replace identity headers and prevent untrusted access to the backend. Set `identity` to `tailscale`, supply the bare HTTPS `origin` and one exact `allowed_login`, and omit `token_file`. Only set `operator_login` to that same identity when granting operator access. Design ships here. Keep private modules, catalogs and board data external. Check [release and rollback](docs/release.md) before changing a running service.

See [Web host settings](docs/configuration.md) for optional fields and [the workspace guide](docs/workspace.md) for browser controls.

## Local Threads

Use the [local setup](#start-a-local-host) on a private account with a trusted
browser profile. Start Web in a foreground terminal on the machine itself.
Open **Threads** at the printed `http://127.0.0.1:<port>` address. Enter
`pair` followed by the entire 32-character ID from that browser in the Web
terminal. Only confirm an ID you can see in your own browser. It expires in
two minutes. Once the terminal says `[web] Threads paired`, reopen **Threads**.
If **New thread** is unavailable, check the operator connection and the existing
[thread settings](https://github.com/HJK6/pentacle/blob/main/docs/thread-ledger.md).

On a new installation, Threads in a browser works only on the machine that
runs Pentacle Web. A browser on another device shows “Threads unavailable”
unless the installation is already set up for it.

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
configured. It cannot grant Threads access on its own. Tailscale uses its
existing operator binding and separate draft namespace. Web has no sign-out there,
so saved drafts stay in the browser until you clear its site data.

Pairing protects the Threads interface and its draft storage. Ordinary
chat, search, history, notices and files retain their existing permissions
and may show the same messages. Only give Web access to trusted users.
Anyone who controls the host account or code served from the same origin
can act with its privileges.

## Development

See [source ownership and tests](IMPORT.md) for pinned fixtures, browser journeys and CI. For a different client, use the [public daemon protocol](https://github.com/HJK6/pentacle/blob/main/docs/chat_protocol.md#independent-client-walkthrough) and [Python example](https://github.com/HJK6/pentacle/blob/main/services/chat-stream-v2/tools/independent_client_example.py).

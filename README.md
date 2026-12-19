# Pentacle Web

The browser app and its Node host serve chat, terminals, dashboards and reports at `/`. Existing links to `/next` and `/next/` redirect to the root with their query intact. The host connects to a separately installed [Pentacle daemon](https://github.com/HJK6/pentacle#quick-start) and exposes the authenticated `/cc` bridge to the browser.

## Build

Use Node 22, npm, Python 3.13, native build tools and tmux. A clean web checkout builds on its own.

```sh
npm ci
npm run build:web
node scripts/verify-build.cjs "$(git rev-parse HEAD)"
```

The verifier prints the release commit, build ID and asset hashes. For an exported source archive, write its full web commit plus a newline to `build-sha.txt` at the archive root before building. Install dependencies on the target platform so the native terminal helper can run. Generated output lives in `renderer/dist/web`.

## Start a local host

Use a dedicated account and a trusted daemon. A signed-in user can access files and terminal sessions as the host account. Create a private directory outside the checkout with mode `0700`. Use absolute, resolved paths and separate regular files owned by your account with mode `0600`. Put a random web login secret in `login.token` and the matching daemon credential in a **different** file, `daemon.token`. Keep both away from asset directories. Create separate catalog and Design directories, which can initially be empty.

Adapt this example for `host.json`.

```json
{
  "bind": "127.0.0.1",
  "port": 8080,
  "identity": "token",
  "origin": "http://127.0.0.1:8080",
  "token_file": "/private/example/login.token",
  "credential": "/private/example/daemon.token",
  "profile": "/private/example/profile.js"
}
```

The profile is a single literal assignment containing strict JSON. The host parses it as data. Match the daemon URL, host identity and credential path to your installation.

```js
module.exports = {
  "chatStream": {
    "url": "ws://127.0.0.1:7791",
    "tokenPath": "/private/example/daemon.token",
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

## Development

See [source ownership and tests](IMPORT.md) for pinned fixtures, browser journeys and CI. For a different client, use the [public daemon protocol](https://github.com/HJK6/pentacle/blob/main/docs/chat_protocol.md#independent-client-walkthrough) and [Python example](https://github.com/HJK6/pentacle/blob/main/services/chat-stream-v2/tools/independent_client_example.py).

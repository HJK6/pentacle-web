# Shared web release and recovery

The web repository owns the browser and Node host. The daemon stays on its own release. This procedure upgrades one existing macOS LaunchAgent behind the current HTTPS identity proxy. It never creates a production job, changes a proxy mapping, edits a profile or deletes an old package.

## Rehearse before requesting a window

Use a clean checkout of the accepted web commit with Node 22, Python 3.13, npm, OpenSSL, tmux and lsof. Keep npm lifecycle scripts enabled so the Darwin terminal helper is executable. Require the hosted `unit-and-build`, `desktop-gate` and `native-release-rehearsal` results. The hosted archive tests require GitHub-hosted runners and the checkout path supplied by the workflow. Do not emulate those environment variables locally.

Run the following from the checkout on the serving Mac, in a disposable login context with no private configuration or provider credentials.

```sh
npm ci
npm run build:web
node --test scripts/desktop-probe.test.cjs scripts/desktop-probe-integration.test.cjs
python3 scripts/desktop-release-test.py --disposable-macos
```

The local Mac rehearsal creates a unique label, alternate loopback ports, private temporary home and runtime, placeholder operator, isolated tmux server, synthetic daemon protocol fixture and local TLS proxy. It stages the exact Git archive and builds a distinct previous package with the legacy CLI. It checks a real native spawn, marker and exit, then exercises create, resize, write, read and exit over `/cc`. It switches, restarts, corrupts one served bundle response, proves automatic recovery, switches again and executes the saved put-back. Require changed PIDs, restored descriptor bytes, build ID, bundle and injected entry, accepted and refused viewers, matching history after reconnect, unchanged daemon and complete cleanup. Retain the receipt and command exit codes privately. The synthetic daemon complements the pinned daemon and browser gates. Linux developers can run `python3 scripts/desktop-release-test.py --loopback` after the build for a local fixture with simulated job control and synthetic SHAs. Only the Mac run exercises launchd.

## Prepare the real switch

The release owner coordinates the web, phone, Threads and daemon windows with the front desk. Before activation record the recovery owner, the rehearsed 15-second job exit and 60-second listener deadlines, final review, CI, merged SHA and fresh runtime identity. Stop on drift or a missing receipt. Keep the existing host serving until the window is granted.

Use a fresh private transaction directory outside both releases and served data. Set `HOST_CONFIG` to its absolute, canonical JSON file. Use owner-only directories (0700), files (0600) and no symlinks. Keep the existing executable profile untouched. Supply a release-local data-only mapping for the new host, outside the immutable app, using the existing separate credential. Use `module.exports = <JSON>;` with `chatStream.url` naming the existing local daemon by IPv4 loopback and port, `chatStream.tokenPath` naming the separate credential, and `dashboards.catalogRoot` and `dashboards.designLibraryRoot` naming the existing data directories. Keep private server modules outside served data. Never copy these inputs into Git, the package or public evidence.

The JSON combines the validated host settings with deployment metadata.

| Fields | Required values |
| --- | --- |
| `bind`, `port`, `origin`, `https_port` | Existing IPv4 loopback address, listener port, bare HTTPS origin and public port |
| `identity`, `allowed_login`, `operator_login` | `tailscale` and the same single existing login in both fields |
| `legacy_profile` | Absolute path from the existing `--profile` argument. The legacy file must be regular, single-link, mode 0444, with a 0555 parent, both owned by the service user. No symlinks |
| `profile`, `credential` | Separate canonical paths to the private data-only mapping and existing credential |
| `label`, `plist`, `release_root` | Existing label, absolute plist path and absolute parent of the immutable `<full-sha>-web` directories |
| `node`, `npm`, `launchctl`, `lsof`, `tailscale` | Absolute tool paths. Node must match the loaded job |
| `probe_stream` | An authorized, quiet session with existing history. Use a different controlled stream for the send journey |

**The release owner must verify equivalence before staging or changing the job.** Compare the mapped settings with the authorized private inventory, including host IDs and routing, daemon endpoint and credential, identity and origin, features, local and remote readers, dashboard catalog, private boards and their server modules, and Design root. Confirm that the legacy descriptor uses exactly `--profile`, `--bind`, `--port`, `--auth`, `--allow-login`, `--operator-login` and `--origin`. Do not execute, import, copy or chmod the legacy profile to make the mapping. Stop if any setting is unaccounted for.

After that review, privately record `equivalence.json` beside the config with mode 0600. Replace each placeholder with the lowercase SHA-256 of the exact file bytes, including any final newline. Hash the legacy file in place. These are explicit owner confirmations. The tool cannot determine semantic equivalence from hashes.

```json
{
  "settings_verified": true,
  "boards_verified": true,
  "credential_verified": true,
  "sha256": {
    "legacy_profile": "<existing profile digest>",
    "config": "<host config digest>",
    "profile": "<data-only mapping digest>",
    "credential": "<existing credential digest>"
  }
}
```

Read `launchctl print` for the precise GUI job, the actual plist, listening PID and owner, authenticated health and bundle. Set `OLD_SHA` from those consistent observations and `WEB_SHA` to the full accepted web commit. Ignore staging aliases. Set `CHECKOUT` to the reviewed checkout. Keep it and both immutable packages available throughout recovery.

```sh
umask 077
cd "$CHECKOUT"
python3 scripts/desktop-release.py stage "$HOST_CONFIG" "$CHECKOUT" "$WEB_SHA"
python3 scripts/desktop-release.py prepare "$HOST_CONFIG" "$OLD_SHA" "$WEB_SHA"
```

Staging uses a fresh Git archive in `<release_root>/<WEB_SHA>-web/app`, stamps the SHA, installs the lockfile, builds and tests native PTY, writes the asset manifest beside the app and removes write permissions. Never reuse a partial directory. Preparation validates the candidate and maps the current server arguments to `--config` only if all seven arguments match and the reviewed input digests agree. It preserves the other plist keys. The original job keeps its own profile and arguments for recovery. Resolve divergent settings with the host owner before proceeding.

Inspect the private `staged.json`, `transaction.json` and executable `put-back` beside the config. The transaction contains the exact previous plist, both tree fingerprints, external input fingerprints, loaded descriptor digest, listener owner and PID, health, asset hashes and daemon welcome identity. Keep the entire journal private. Never use an old transaction for another release.

## Switch and verify

During the granted window run the following from the reviewed checkout.

```sh
python3 scripts/desktop-release.py switch "$HOST_CONFIG"
python3 scripts/desktop-release.py verify "$HOST_CONFIG"
```

The switch rechecks the preimage, boots out only the owned job, waits for exit, repoints the working directory and server argument, then bootstraps and binds a new PID to the configured listener. The readback checks authenticated HTTPS, direct loopback health, identity refusals, root bytes, query-preserving redirects, retired routes, config projection, asset hashes, dashboard and Design samples, socket origin, history and reconnect. It compares the direct daemon welcome and socket runtime independently of the web SHA and CI pin. Require the journal phase `active` and review timings.

On the original URL also verify the browser and phone journeys. Follow a direct chat link, send one controlled message, match one reply, reconnect without duplicates and check retained preferences. Verify the operator dashboard, a disposable terminal session and unchanged mobile and daemon service. Record digest-only results. The command does not send chat messages or establish mobile continuity.

## Put back immediately on failure

A failed activation or post-switch verification attempts restoration automatically. On any missing proof, unexpected identity, failed journey or timeout, check the private journal. If restoration is still needed, run the saved executable once.

```sh
"$(dirname "$HOST_CONFIG")/put-back"
```

It checks unchanged external inputs, the previous package and current job ownership, restores the exact plist and mode, starts the previous app and repeats the readbacks. Require `restored`, matching original served bytes and history, the original proxy, a verified listener and unchanged daemon. Repeat the browser, terminal and mobile checks. If ownership is unclear, an input changed or recovery fails, halt, preserve both releases and all evidence and notify the front desk immediately. Never boot out a foreign job. Keep the prior package until the release owner confirms live acceptance and separately authorizes retirement.

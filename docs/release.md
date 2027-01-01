# Shared web release and recovery

This page is for a managed macOS host behind an identity proxy. If you installed Web with the Pentacle quick start, follow the [upgrade guide](https://github.com/HJK6/pentacle/blob/main/UPGRADE.md) instead.

The web repository owns the browser and Node host. The daemon stays on its own release. This procedure upgrades one existing macOS LaunchAgent behind the current HTTPS identity proxy. It never creates a production job, changes a proxy mapping, edits a profile or deletes an old package.

## Rehearse before requesting a window

Use a clean checkout of the accepted web commit with Node 22, Python 3.13, npm, OpenSSL, tmux and lsof. Keep npm lifecycle scripts enabled so the Darwin terminal helper is executable. Require the hosted `unit-and-build`, `desktop-gate` and `native-release-rehearsal` results. The hosted archive tests require GitHub-hosted runners and the checkout path supplied by the workflow. Do not emulate those environment variables locally.

Run the following from the checkout on the serving Mac, in a disposable login context with no private configuration or provider credentials.

```sh
npm ci
npm run build:web
# Alternatively set PENTACLE_CHROME to an existing local Chrome executable.
export PLAYWRIGHT_BROWSERS_PATH="$HOME/Library/Caches/ms-playwright"
npx playwright install chromium
node --test scripts/desktop-probe.test.cjs scripts/desktop-probe-integration.test.cjs
python3 scripts/desktop-release-test.py --disposable-macos
```

The Mac rehearsal creates a unique label, alternate loopback ports, private temporary home and runtime, placeholder operator, isolated tmux server, synthetic daemon with a dashboard catalog and local TLS proxy. It stages the exact Git archive and builds a synthetic previous package with the six legacy options and a private `PENTACLE_CONFIG`. Both disposable profiles use the same synthetic credential. Before the switch, a different credential reference must fail while the old job stays in place. The rehearsal keeps one browser document open through conversion, restart and recovery. Require `credential_reused`, `mismatch_refused` and `browser_reconnected` in the receipt. The rehearsal checks a real native spawn, marker and exit, then exercises create, resize, write, read and exit over `/cc`.

The rehearsal covers the initial switch, restart, failed readback and saved
put-back. It also upgrades an already converted job, verifies the new release
and forces a readback failure. Check `repeat_upgrade` and
`repeat_failure_restored` in the receipt. The second recovery must bring back
the preceding `--config` build with identical settings. Require changed PIDs, restored binary plist bytes and mode, unchanged legacy file and parent, matching build ID, bundle and injected entry, accepted and refused viewers, matching history after reconnect, unchanged daemon and complete cleanup. Retain the receipt and command exit codes privately. The synthetic daemon complements the pinned daemon and browser gates. Linux developers can run `python3 scripts/desktop-release-test.py --loopback` after the build for a local fixture with simulated job control and synthetic SHAs. Only the Mac run exercises launchd.

## Prepare the real switch

The release owner coordinates the web, phone, Threads and daemon windows with the front desk. Before activation record the recovery owner, the rehearsed 15-second job exit and 60-second listener deadlines, final review, CI, merged SHA and fresh runtime identity. Stop on drift or a missing receipt. Keep the existing host serving until the window is granted.

Use a fresh private transaction directory outside both releases and served data. Set `HOST_CONFIG` to its absolute, canonical JSON file. Use owner-only directories (0700), files (0600) and no symlinks. Keep the existing executable profile untouched. Supply a release-local data-only mapping for the new host, outside the immutable app, using the existing separate credential. Use `module.exports = <JSON>;` with `chatStream.url` naming the existing local daemon by IPv4 loopback and port, `chatStream.tokenPath` naming the separate credential, and `dashboards.catalogRoot` and `dashboards.designLibraryRoot` naming the existing data directories. Keep private server modules outside served data. Never copy these inputs into Git, the package or public evidence.

For an existing managed Threads binding, keep the mapping beside the original profile in its private 0700 directory. Leave `thread-storage-scope.v1.json` untouched. A checkout cannot use an adjacent record. An invalid record disables Threads. If the host detects a record appearing, disappearing or changing the storage name, Threads stays unavailable until restart. Starting without a record selects default storage, which can make managed drafts appear missing. Deleting the record does not revoke access.

Before switching, record the expected mode privately. For a managed release require `Threads managed` and the same nonempty namespace on both sides. For `Threads default` keep the same canonical profile filename, origin, daemon endpoint and exact operator login. Compare the namespace wherever both versions support it. An older release without default access loses that feature on rollback. Keep its configuration and the browser's site data intact. Restore the original release and profile together.

Check the startup mode and authenticated scope with the actual app roots before switching, after activation, after restart and after rollback. An older managed release without a mode line must return its original record's namespace. Stop or restore on a missing expected scope, unexpected mode or changed name. Keep the comparisons private and report only the outcome.

On a direct local token installation, keep `thread-local-browser.v1.json` if it exists, the private profile directory, endpoint, daemon credential and browser site data. Confirm an old draft survives the update without sending, and another signed-in browser can use Threads without seeing it. Rollback to a version requiring local pairing needs the old binding and browser key. Save new drafts before rolling back. See [Local Threads](../README.md#local-threads) before retiring a binding.

The JSON combines the validated host settings with deployment metadata.

| Fields | Required values |
| --- | --- |
| `bind`, `port`, `origin`, `https_port` | Existing IPv4 loopback address, listener port, bare HTTPS origin and public port |
| `identity`, `allowed_login`, `operator_login` | `tailscale` and the same single existing login in both fields |
| `legacy_profile` | Canonical absolute path from exactly one of the two supported legacy sources below. The file must be regular and single-link. The service user must own both file and parent. No symlinks |
| `profile`, `credential` | Separate canonical paths to the private data-only mapping and existing credential |
| `label`, `plist`, `release_root` | Existing label, absolute plist path and absolute parent of the immutable `<full-sha>-web` directories |
| `node`, `npm`, `launchctl`, `lsof`, `tailscale` | Absolute tool paths. Node must match the loaded job |
| `readback` | Omit for signed-in verification. Set to `"local"` only for an approved deployment without a test login |
| `probe_stream` | Use JSON `null` with local verification. Otherwise name an authorized, quiet session with existing history and use a different controlled stream for the send journey |

**The release owner must verify equivalence before staging or changing the job.** Compare the mapped settings with the authorized private inventory, including host IDs and routing, daemon endpoint and credential, identity and origin, features, local and remote readers, dashboard catalog, private boards and their server modules, and Design root. Keep the existing `dashboards.catalogSpecId`. For builds with dashboard embeds, confirm a visible web adapter without host actions exists in both the installed and live catalogs. The signed-in probe verifies the adapter script against the installed catalog, checks that the raw template returns 404 and compares the authorized board page with the frozen HTML.

Require exactly one each of `--bind`, `--port`, `--auth`, `--allow-login`, `--origin` and `--operator-login`, with values matching the release config. Match the legacy source to its existing permissions.

| Legacy source | File | Parent |
| --- | --- | --- |
| Six options and `EnvironmentVariables.PENTACLE_CONFIG` equal to `legacy_profile` | 0600 | 0700 |
| Six options plus `--profile` equal to `legacy_profile`, no profile environment | 0444 | 0555 |

Stop on extra arguments, mixed sources, `PENTACLE_DESKTOP_CONFIG`, inherited profile settings, loaded environment drift or any unaccounted setting. Do not execute, import, copy or chmod the legacy profile to make the mapping.

Point both `credential` and `chatStream.tokenPath` at the existing credential file. Confirm that it is a canonical absolute path with no symlink components and a single link. Its owner must be the service user, with mode 0600 on the file and 0700 on its immediate parent. If the file cannot be reused, stop before staging. Do not rotate it or change its permissions. Both the switch and put-back leave it in place.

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

### Verification without a test login

For a single-operator host with no separate test login, keep the login and
authentication rules unchanged. Run the full signed-in journey on the exact
build in isolation first. Verify the open tab, history, controlled send and
reply, dashboard, reload, restart and restoration. Also require
`local_roundtrip` in the rehearsal receipt. Never use the operator's browser
or credentials.

Only after that proof and owner review, choose `"readback": "local"` and
`"probe_stream": null` together in the private transaction. The same mode
applies to preparation, switch, restart, verification and rollback. There
is no fallback to this mode on authentication failure.

Local verification checks the loaded descriptor, process and listener, the
proxy route, the release folder and the hashes of the startup and Web files.
An anonymous loopback request must receive the expected identity refusal on
the root, health and bundle routes. This proves the listener is responding and
enforcing access control. It cannot prove an authenticated health response,
rendered page, user session or conversation. Do not record those as live passes.

Before each new start, mark the current end of the job output. Require a fresh
`[desktop] startup` record after that point matching the active receipt's PID
and startup digest. Follow only `[desktop] connections` counts with that PID
and start time. The three local refusal checks contribute to the refusal count.
Legacy hosts have no such records. For the legacy side of preparation and
restoration, compare the on-disk hashes and descriptor with the retained
release and require the responding listener to belong to the loaded process.
A restored process may have a new PID. Ignore stale records from prior starts.
Observe counts by time without recording identities or content. An accepted connection alone cannot identify a tab.
Keep reconnect pending until normal use if there is no evidence of an open tab.
Keep the previous release and put-back ready for at least the first hour,
monitor errors and refusals, and be ready to restore within five minutes.

### Subsequent Web upgrades

When the running job already uses `--config`, leave that file, its receipt and
the original transaction directory in place. Make a fresh private directory
for this upgrade. Use a new `HOST_CONFIG` there with the same settings and
absolute paths as the installed descriptor. Keep the readback mode. For signed-in checks only, `probe_stream` may change
to name the new disposable chat. Review the inputs again and write a fresh
`equivalence.json` beside the new file. Keep both receipts available.

The service keeps its original `--config` path. Only the working directory and
the server path move to the new release. Preparation validates the installed
file with the new server. All transactions for the same release root share
a lock. Use this upgrade's `put-back` to restore the immediately preceding Web
build and its exact plist. Verify that build before considering further action.

### Stage the selected revision

Read `launchctl print` for the precise GUI job, the actual plist, listening PID and owner. Verify the current release using the selected mode. Set `OLD_SHA` from those consistent observations and `WEB_SHA` to the full accepted web commit. Ignore staging aliases. Set `CHECKOUT` to the reviewed checkout. Keep it and both immutable packages available throughout recovery.

```sh
umask 077
cd "$CHECKOUT"
python3 scripts/desktop-release.py stage "$HOST_CONFIG" "$CHECKOUT" "$WEB_SHA"
python3 scripts/desktop-release.py prepare "$HOST_CONFIG" "$OLD_SHA" "$WEB_SHA"
```

Staging uses a fresh Git archive in `<release_root>/<WEB_SHA>-web/app`, writes `build-sha.txt` before installing the lockfile, builds and tests native PTY, verifies the build commit, writes the asset manifest beside the app and removes write permissions. Never reuse a partial directory. Preparation validates the candidate and maps the current server arguments to `--config` only if the descriptor and reviewed input digests agree. It removes the legacy `PENTACLE_CONFIG` from the candidate, preserving unrelated environment entries and plist keys. The saved original retains its own profile and arguments for recovery.

Inspect the private `staged.json`, `transaction.json` and executable `put-back` beside the config. The transaction contains the exact previous plist, both tree fingerprints, external input fingerprints, loaded descriptor digest, listener owner and PID, and asset hashes. Signed-in verification also records health and daemon welcome identity. Local verification records the anonymous refusal and local process checks. Keep the entire journal private. Never use an old transaction for another release.

## Switch and verify

During the granted window run the following from the reviewed checkout.

```sh
python3 scripts/desktop-release.py switch "$HOST_CONFIG"
python3 scripts/desktop-release.py verify "$HOST_CONFIG"
```

The switch rechecks the preimage, boots out only the owned job and waits for its launchd record, listener and PID to disappear. It then repoints the working directory and server argument, bootstraps and binds a new PID to the configured listener. Never bootstrap while the previous PID survives. The signed-in readback checks authenticated HTTPS, direct loopback health, identity refusals, root bytes, query-preserving redirects, retired routes, config projection, asset hashes, dashboard and Design samples, socket origin, history and reconnect. It compares the direct daemon welcome and socket runtime independently of the web SHA and CI pin. Require the journal phase `active` and review timings.

For a planned restart of this active transaction during an authorized window, run `python3 scripts/desktop-release.py restart "$HOST_CONFIG"` followed by `verify` with the same config. Require a fresh PID and the same served build.

For the signed-in journey, keep a dedicated test tab open on the original URL before switching. Require the same tab to reconnect without a sign-in prompt and show its previous conversation. Repeat this check after put-back. On the original URL also verify the browser and phone journeys. Follow a direct chat link, send one controlled message, match one reply, reconnect without duplicates and check retained preferences. Verify the operator dashboard, a disposable terminal session and unchanged mobile and daemon service. Record digest-only results. The command does not send chat messages or establish mobile continuity.

## Put back immediately on failure

A failed activation or post-switch verification attempts restoration automatically. On any missing proof, unexpected identity, failed journey or timeout, check the private journal. If restoration is still needed, run the saved executable once.

```sh
"$(dirname "$HOST_CONFIG")/put-back"
```

It checks unchanged external inputs, the previous package and current job ownership, restores the exact plist and mode, starts the previous app and repeats the readbacks. Require `restored`, matching original release hashes, the original proxy and a verified listener. For the signed-in journey also verify the original served bytes, history and daemon, then repeat the browser, terminal and mobile checks. If ownership is unclear, an input changed or recovery fails, halt, preserve both releases and all evidence and notify the front desk immediately. Never boot out a foreign job. Keep the prior package until the release owner confirms live acceptance and separately authorizes retirement.

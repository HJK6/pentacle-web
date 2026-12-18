# Web source and verification

This repository owns the browser and Node host. The migration starts from web commit `18436bd436b59a69642434c72942c11980d1f721` and imports the supported UI and host from [Pentacle at 4424e73d](https://github.com/HJK6/pentacle/tree/4424e73d53868ea17b68c653b9336cfae714902d). The cut includes the working-turn reducer and display fixes in #1140 and the Threads daemon changes through #1144. Later browser work belongs here. Keep [the MIT notice](LICENSE) and [font notices](renderer/assets/fonts/README.md) with their sources.

## What ships

- The build starts at `renderer/next`. It includes the browser bridge, presentation and state modules, terminal, voice and report helpers, the Design frame, manifest, hashed launcher icons, fonts and styles. The report stylesheet isolates the report rules from the original shared stylesheet. Keep the launcher source for provenance. Only the build output is served.
- `server`, `main`, `config-loader.js` and `lib` provide the host, bridge, catalog, external module access, Design readers, local and remote file access and terminal adapter. The Python preview helper, native PTY setup and Design verification worker are runtime dependencies outside the browser graph. Private boards and deployment inputs remain external.
- The host uses the independent descriptor, browser-safe settings and viewer checks. Web retains history recovery across disjoint windows, lazy updates, protocol mismatch states and client-owned version bounds. The schema in build metadata comes from the daemon pin. The actual daemon identifies itself in its welcome frame. Web and daemon release IDs are independent.
- Unit fixtures exercise shared rendering and voice bindings outside the production entry. The older app, retired dashboards, daemon sources, generated bundles and separate Float demo are outside this import. The mobile client keeps its own pins.

## Shared sources

Change shared chat code and daemon-used Design tooling upstream in [Pentacle](https://github.com/HJK6/pentacle). For a deliberate update, select a reviewed commit and record its full SHA and upstream tree in [the chat pin](config/pentacle-chat-core-pin.json). Copy the complete `pentacle-chat-core` tree except tests, keeping exactly the two listed fixture files. Record the resulting Git tree, keep both npm aliases linked locally and update the lockfile together. Copy `lib/design_*.cjs` from the same source including the worker. Verify the committed projection and both installed links with `scripts/verify-pins.cjs`. Pass a second upstream checkout if its commit differs from the test daemon.

[The daemon pin](config/pentacle-daemon-pin.json) selects the Python projector, public contract and browser fixtures independently. Its previous commit is a compatibility check for overlapping behavior. Only the current projector defines expected lane membership, seats and lead seat. There is no automatic source sync.

## Verification

Build first using the [README](README.md). Use a disposable test environment with isolated home, temporary and runtime directories, loopback networking for fixtures and synthetic credentials. Install tmux, SQLite, OpenSSL and Chromium with Playwright. Set `DAEMON` to the absolute path of a clean checkout of the daemon pin, `VENV` to a new virtual environment path and `REPORTS` to a private output directory outside both trees.

```sh
python3.13 -m venv "$VENV"
. "$VENV/bin/activate"
python -m pip install -r "$DAEMON/services/chat-stream-v2/requirements.txt"
npm ci --prefix "$DAEMON" --ignore-scripts
npx playwright install chromium
node scripts/verify-pins.cjs "$DAEMON"
PYTHONPATH="$DAEMON/services/chat-stream-v2:$DAEMON/services" npm test
node --test test/desktop_config.test.js test/desktop_version_states.test.js \
  test/e2e/desktop-gate.test.cjs scripts/desktop-probe.test.cjs scripts/desktop-probe-integration.test.cjs
PENTACLE_WEB_GATE_REPORT_ROOT="$REPORTS" node test/e2e/web_gate.js "$DAEMON"
```

[Desktop checks](.github/workflows/desktop.yml) owns the following evidence.

- `unit-and-build` compares checkout and archive manifests before fetching the daemon, verifies shared code, runs the projector and public contract tests, checks for private residue and runs host, browser and release tests.
- `desktop-gate` exercises the hosted root, authenticated transcript, redirects and reconnect. The full browser journeys include a real composer send with a correlated reply, recovery, desktop and phone layouts, interruptions and cleanup. `previous-daemon` repeats the hosted compatibility probe on the older pin.
- `native-release-rehearsal` tests the native host and recovery on macOS. Hosted-only checks refuse local execution. Preserve those guards. Follow the [release procedure](docs/release.md) for the separate rehearsal on the deployment machine.

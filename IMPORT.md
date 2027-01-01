# Web source and verification

This repository owns the browser and Node host. The browser and host were imported together from [Pentacle ab7d2b14](https://github.com/HJK6/pentacle/tree/ab7d2b149af5263973f4236d7a0c49422f66ee54) on top of Web `c42755452ee3ce33e2aab40fb961d37bbf566e2b`. The import includes Threads, dashboard embeds, reports, video and the on-demand terminal. Keep [the MIT notice](LICENSE) and [font notices](renderer/assets/fonts/README.md) with their sources.

The paired host and browser login changes and history fixes came from
[Pentacle 195cafba](https://github.com/HJK6/pentacle/tree/195cafbaa447bfbd3613d8932fae65013f618413).
The [daemon pin](config/pentacle-daemon-pin.json) records the source revision
for the latest integrated changes, including thread Status and recaps.
[Pentacle afb5d1cd](https://github.com/HJK6/pentacle/tree/afb5d1cdb564358d8dcbe23ff86cee5a0807f165)
added thread labels. Web keeps the history cursor and session generation
when a page and its labels arrive together.

## What ships

- The build starts at `renderer/next`. It includes the browser bridge, presentation and state modules, terminal, voice and report helpers, the Design frame, manifest, hashed launcher icons, fonts and styles. The report stylesheet isolates the report rules from the original shared stylesheet. Keep the launcher source for provenance. Only the build output is served.
- `server`, `main`, `config-loader.js` and `lib` provide the host, bridge, catalog, external module access, Design readers, local and remote file access and terminal adapter. The Python preview helper, native PTY setup and Design verification worker are runtime dependencies outside the browser graph. Private boards and deployment inputs remain external.
- The host uses the independent descriptor, browser-safe settings and viewer checks. Web retains history recovery across disjoint windows, lazy updates, protocol mismatch states and client-owned version bounds. The schema in build metadata comes from the daemon pin. The actual daemon identifies itself in its welcome frame. Web and daemon release IDs are independent.
- Unit fixtures exercise shared rendering and voice bindings outside the production entry. The older app, retired dashboards, daemon sources, generated bundles and separate Float demo are outside this import. The mobile client keeps its own pins.

## Shared sources

Change shared chat code and daemon-used Design tooling upstream in [Pentacle](https://github.com/HJK6/pentacle). For a deliberate update, select a reviewed commit and record its full SHA and upstream tree in [the chat pin](config/pentacle-chat-core-pin.json). Copy the complete `pentacle-chat-core` tree except tests, keeping only the fixture files listed in the pin. Record the resulting Git tree, keep both npm aliases linked locally and update the lockfile together. Copy `lib/design_*` from the same source including the worker and style definitions, except `lib/design_routes.cjs`, which belongs to Web. Verify the committed projection and both installed links with `scripts/verify-pins.cjs`. Pass a second upstream checkout if its commit differs from the test daemon.

[The daemon pin](config/pentacle-daemon-pin.json) selects the Python projector, public contract and browser fixtures independently. Its previous commit is a compatibility check for overlapping behavior. Only the current projector defines expected lane membership, seats and lead seat. There is no automatic source sync.

`pentacle-atrium` is the complete tree of the commit in [the Atrium pin](config/pentacle-atrium-pin.json). To update it, replace the directory with that commit's files and record the new version, commit and tree. Change the display upstream in [pentacle-atrium](https://github.com/HJK6/pentacle-atrium). `renderer/next/atrium` holds only the card and the mapping from sessions to its frame.

## Integration with a candidate daemon

The normal browser suite checks the committed daemon pin. Core can also run the installed-client check against an explicitly selected, clean candidate. Use a separate checkout for that daemon and record both full commits.

```sh
candidate=$(git -C "$DAEMON" rev-parse HEAD)
node test/e2e/web_gate.js "$DAEMON" --scenario installed-client-seam --candidate-commit "$candidate"
WEB_GATE_DAEMON="$DAEMON" WEB_GATE_CANDIDATE_COMMIT="$candidate" node --test test/e2e/web_gate_interrupt.test.js
```

## Verification

Building Web works on its own. Running `npm test` requires the
[pinned daemon checkout](config/pentacle-daemon-pin.json), its dependencies
and the environment variables shown below.

Build first using the [README](README.md). Use a disposable test environment with isolated home, temporary and runtime directories, loopback networking for fixtures and synthetic credentials. Install tmux, SQLite, OpenSSL and Chromium with Playwright. Set `DAEMON` to the absolute path of a clean checkout of the daemon pin, `VENV` to a new virtual environment path and `REPORTS` to a private output directory outside both trees.

```sh
python3.13 -m venv "$VENV"
. "$VENV/bin/activate"
python -m pip install -r "$DAEMON/services/chat-stream-v2/requirements.txt"
npm ci --prefix "$DAEMON" --ignore-scripts
npx playwright install chromium
node scripts/verify-pins.cjs "$DAEMON"
WEB_GATE_DAEMON="$DAEMON" PYTHONPATH="$DAEMON/services/chat-stream-v2:$DAEMON/services" npm test
node --test test/desktop_config.test.js test/desktop_version_states.test.js \
  test/e2e/desktop-gate.test.cjs scripts/desktop-probe.test.cjs scripts/desktop-probe-integration.test.cjs
PENTACLE_WEB_GATE_REPORT_ROOT="$REPORTS" node test/e2e/web_gate.js "$DAEMON"
```

[Web checks](.github/workflows/desktop.yml) owns the following evidence.

- `unit-and-build` compares checkout and archive manifests before fetching the daemon, verifies shared code, runs the projector and public contract tests, checks for private residue and runs host, browser and release tests.
- `desktop-gate` exercises the hosted root, authenticated transcript, redirects and reconnect. The installed-client check uses a fresh daemon because it changes the thread writer policy. The full browser journeys include a real composer send with a correlated reply, recovery, desktop and phone layouts, interruptions and cleanup. `previous-daemon` repeats the hosted compatibility probe on the older pin.
- `native-release-rehearsal` tests the native host and recovery on macOS. Hosted-only checks refuse local execution. Preserve those guards. Follow the [release procedure](docs/release.md) for the separate rehearsal on the deployment machine.

### Room microphone checks

The synthetic capture checks share Web's chat client. Run them in this checkout.

```sh
node --test test/wake_delivery.test.js test/room_mic_delivery.test.js test/room_mic_turns.test.js
```

The optional `tools/room_mic_probe.js` and `tools/verify_room_mic_end.js` use
a disposable worker and loopback fixtures. Keep the [room microphone protocol](https://github.com/HJK6/pentacle/blob/main/docs/room_mic_conversation.md)
and speaker tests with the service. These checks do not open a microphone.

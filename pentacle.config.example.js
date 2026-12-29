// Reference defaults for the web host. For deployment, use --config or
// PENTACLE_DESKTOP_CONFIG to select one private JSON descriptor. Its profile
// must contain only module.exports = <JSON>; with absolute catalogRoot,
// designLibraryRoot and tokenPath values. Keep credentials outside asset roots.
// The daemon controls provider executables, working directories and spawning.
// Optional private backends remain disabled until their adapters are configured.
// For a remote terminal host, add hosts: { workstation: { host: 'host.example',
// user: 'operator', port: 22, tmux: '/usr/bin/tmux' } }, include workstation in
// chatStream.hosts, and use the daemon's matching machine identity.
// On Windows with the daemon and tmux inside WSL, add localWsl: { distro:
// 'Ubuntu-24.04', user: 'operator' } so local terminals attach through wsl.exe.
// Missing maps use the defaults below.
// hostNames: { workstation: 'Workstation' }, // default: capitalise host identity
// hostColors: { workstation: 'royal-blue' }, // default: indexed palette, wrapping
// localHostId: 'local', // default: chatStream.hostMap.local, then chatStream.localHost
// micServerUrl: 'http://127.0.0.1:7780', // default: this local endpoint
// mic: { useStreamHost: false, alwaysOnEnabled: false, autoSpawn: true },
//   // mic.useStreamHost derives http://<chatStream URL hostname>:7780.
//   // autoSpawn is compatibility-only; public main probes, never starts a server.
// wakeWord: 'Computer', // no built-in default; optional mic display text
// hosts: { workstation: { host: 'host.example', user: 'operator', port: 22, tmux: 'tmux' } },
//   // default hosts: {}; port 22, user local OS username, tmux top-level tmux
// remote: { host: 'host.example', user: 'operator', port: 22, tmux: 'tmux' },
//   // default absent; legacy single remote transport and client-mode marker
// dashboards: { catalogSpecId: 'example__dashboard_catalog', catalogRoot: '/path/to/dashboard-catalogs' },
//   // default absent; runtime dashboard catalog (spec id of your catalog asset; web host file root)
// Legacy hosts.js helper inputs (public main uses hosts/tmux instead):
// localTmux: 'tmux', // helper default /opt/homebrew/bin/tmux on macOS, tmux elsewhere
// localSsh: { host: '127.0.0.1', port: 2222, user: 'operator', tmux: 'tmux' }, // default absent
// localWsl: { distro: 'Ubuntu', user: null, tmux: 'tmux' }, // helper defaults shown
// peers: [{ id: 'workstation', host: 'host.example', user: 'operator', port: 22, tmux: 'tmux' }], // default []
// Runtime-only get-config fields: hostIds, isClient, hostname, platform,
// configError and configWarnings are derived by main; do not set them here.
module.exports = {
  "appName": "Pentacle",
  "features": {
    "mic": false, // default false; requires an independently installed, running mic endpoint
    "showTurnDuration": false // default false; timing annotations in Chat
  },
  "chatStream": {
    // hostMap: { local: 'laptop', remote: 'workstation' }, // default {}; exact routing aliases
    // recentLimit: 500, // main default/cap 500; renderer omitted default 5000
    // heartbeatMs: 30000, // default 30000; clamped to 5000..120000 ms
    // openedByLocal: false, // default false; true filters by hostMap.local
    // snapshot: true, // default true; false omits the initial inventory snapshot
    // accountLabels: { codex: { primary: 'operator', secondary: 'collaborator' } }, // private display labels; default {}
    // tokenPath must match the descriptor's credential path.

    "url": "ws://127.0.0.1:7791",
    "hosts": [
      "local"
    ],
    "localHost": "local",
    "tokenPath": "/path/to/private/desktop.token"
  },
  "tmux": "tmux"
};

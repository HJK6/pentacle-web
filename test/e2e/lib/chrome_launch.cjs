'use strict';

// Common Chrome launch policy. Playwright supplies its own headless switch and
// sandbox handling when it launches the browser itself. A raw spawn on Linux
// must disable the sandbox: the CI runner (ubuntu-24.04) restricts unprivileged
// user namespaces, so Chrome's namespace sandbox aborts during startup and the
// process exits before it opens its --remote-debugging-port, leaving every CDP
// connect with ECONNREFUSED. /dev/shm is also small on CI, hence the shm flag.
function headlessChromeArgs(extra = [], { playwright = false } = {}) {
  const rawLinuxSandbox = !playwright && process.platform === 'linux'
    ? ['--no-sandbox', '--disable-dev-shm-usage']
    : [];
  return [
    ...(playwright ? [] : ['--headless=new']),
    ...rawLinuxSandbox,
    '--no-first-run', '--no-default-browser-check', '--use-mock-keychain',
    ...extra,
  ];
}
module.exports = { headlessChromeArgs };

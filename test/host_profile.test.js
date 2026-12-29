'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const WebSocket = require('ws');
const { operator, proxy, request, tailnetArgs, temp, withProfileHost, writeProfile } = require('./fixtures/identity_host.cjs');

test('HTTP, HTML and /cc share only the browser presentation fields', async t => {
  const root = temp(t);
  const marker = 'synthetic-private-setting';
  const file = path.join(root, 'board.cjs');
  fs.writeFileSync(file, `exports.create = ({ options, log }) => {
    log(options.key);
    return () => { throw new Error(options.key); };
  };`);
  const profile = writeProfile(root, {
    appName: 'Public $& </script> name',
    privateSettings: { secret: marker },
    agents: { test: { command: marker } }, hosts: { local: { user: marker } },
    dashboardHub: { url: marker }, mic: { startCommand: marker, key: marker },
    features: { assistantRole: 'example-role', mic: true, dashboards: false, secret: marker },
    repoRoots: [root], artifactDirs: [root], remote: { user: marker },
    chatStream: { hosts: ['local'], localHost: 'home', hostMap: { local: 'home' },
      token: marker, tokenPath: file, secret: marker, accountLabels: { example: { primary: 'Main' } } },
    dashboards: { catalogRoot: root, designLibraryRoot: root, catalogSpecId: 'public-example', secret: marker,
      serverModules: [{ id: 'fixture', path: file, options: { key: marker } }] },
  });
  const logs = [];
  for (const level of ['log', 'warn', 'error']) t.mock.method(console, level, (...args) => logs.push(args));
  await withProfileHost(profile, tailnetArgs(operator, true), async ({ port }) => {
    const get = url => request(port, url, { headers: proxy() });
    const api = JSON.parse((await get('/api/config')).body);
    const html = (await get('/')).body.toString();
    const script = html.match(/window\.__PENTACLE_CONFIG__=(.*?);<\/script>/);
    assert.ok(script);
    assert.deepEqual(JSON.parse(script[1]), api);
    assert.equal(api.appName, 'Public $& </script> name');
    assert.equal(api.features.assistantRole, 'example-role');
    assert.equal(api.chatStream.accountLabels.example.primary, 'Main');
    assert.equal(api.chatStream.hostMap.local, 'home');
    assert.equal(api.dashboards.catalogSpecId, 'public-example');
    assert.equal(Object.hasOwn(api.features, 'dashboards'), false);
    assert.equal(api.hostedDashboardAuthMode, 'identity');
    const socket = new WebSocket(`ws://127.0.0.1:${port}/cc`, { headers: proxy() });
    try {
      await once(socket, 'open');
      socket.send(JSON.stringify({ id: 1, method: 'get-config' }));
      const [data] = await once(socket, 'message');
      const reply = JSON.parse(data);
      assert.equal(reply.ok, true);
      assert.deepEqual(reply.result, api);
    } finally { socket.terminate(); }
    const failure = await get('/dashboards/private-api/fixture/read');
    assert.equal(failure.status, 503);
    for (const content of [html, failure.body.toString(), (await get('/api/health')).body.toString(), JSON.stringify(logs)]) {
      for (const value of [marker, operator, root, 'serverModules', 'tokenPath', 'board.cjs']) {
        assert.equal(content.includes(value), false, 'unexpected private data');
      }
    }
  });
});

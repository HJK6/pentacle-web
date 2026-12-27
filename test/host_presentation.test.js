const test = require('node:test');
const assert = require('node:assert/strict');
const host = require('../renderer/host_presentation');

test('example-only hosts have labels, first-letter badges and stable indexed palette', () => {
  const config = { chatStream: { hosts: ['local', 'workstation', 'build-box', 'desk', 'fifth'] } };
  assert.equal(host.hostLabel(config, 'workstation'), 'Workstation');
  assert.equal(host.hostLabel(config, 'build-box'), 'Build-box');
  assert.equal(host.initial(' Workstation '), 'W');
  assert.equal(host.initial('🖥 desk'), '🖥');
  assert.deepEqual(config.chatStream.hosts.map(id => host.hostColor(config, id)), host.PALETTE);
});

test('local identity uses config precedence and exact mapping, never label substrings', () => {
  const config = { chatStream: { localHost: 'laptop', hostMap: { remote: 'coordinator' } } };
  assert.equal(host.localIdentity(config), 'laptop');
  assert.equal(host.hostLabel(config, 'local'), 'Laptop');
  config.chatStream.hostMap.local = 'mapped';
  assert.equal(host.localIdentity(config), 'mapped');
  config.localHostId = 'explicit';
  assert.equal(host.localIdentity(config), 'explicit');
  assert.equal(host.hostLabel(config, 'local'), 'Explicit');
  assert.equal(host.streamHost(config, 'local'), 'mapped');
  assert.equal(host.streamHost(config, 'remote'), 'coordinator');
  assert.equal(host.streamHost(config, 'unmapped-studio'), 'unmapped-studio');
  assert.equal(host.hostLabel({}, ''), 'Local');
});

test('explicit names and palette tokens override defaults for desktop or mapped identity', () => {
  const config = { chatStream: { hosts: ['local', 'remote'], hostMap: { remote: 'server' } }, hostNames: { server: 'Build SERVER' }, hostColors: { server: 'orange' } };
  assert.equal(host.hostLabel(config, 'remote'), 'Build SERVER');
  assert.equal(host.hostColor(config, 'remote'), 'orange');
  config.hostNames.remote = 'Alias'; config.hostColors.remote = 'red';
  assert.equal(host.hostLabel(config, 'remote'), 'Alias');
  assert.equal(host.hostColor(config, 'remote'), 'red');
  config.hostColors.remote = 'invalid-token'; delete config.hostColors.server;
  assert.equal(host.hostColor(config, 'remote'), 'red');
});

test('local presentation overrides do not change transport and own their colour', () => {
  const config = { localHostId: 'display-machine', chatStream: { localHost: 'legacy-local' }, hostColors: { 'display-machine': 'red', 'transport-machine': 'royal-blue' } };
  assert.equal(host.streamHost(config, 'local'), 'legacy-local');
  config.chatStream.hostMap = { local: 'transport-machine' };
  assert.equal(host.streamHost(config, 'local'), 'transport-machine');
  assert.equal(host.hostColor(config, 'local'), 'red');
  config.hostColors.local = 'orange';
  assert.equal(host.hostColor(config, 'local'), 'orange');
});

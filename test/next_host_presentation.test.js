'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const host = require('../renderer/host_presentation');
const { renderLimitsView } = require('../renderer/next/limits_view');

test('a machine is named from its identity: capitalised id, local precedence, exact mapping only', () => {
  const config = { chatStream: { localHost: 'laptop', hostMap: { remote: 'coordinator' } } };
  assert.equal(host.hostLabel(config, 'build-box'), 'Build-box');
  assert.equal(host.hostLabel(config, 'local'), 'Laptop');
  config.chatStream.hostMap.local = 'mapped';
  assert.equal(host.hostLabel(config, 'local'), 'Mapped');
  config.localHostId = 'explicit';
  assert.equal(host.hostLabel(config, 'local'), 'Explicit');
  assert.equal(host.streamHost(config, 'local'), 'mapped', 'the display identity does not move the transport');
  assert.equal(host.streamHost(config, 'remote'), 'coordinator');
  assert.equal(host.streamHost(config, 'remote-two'), 'remote-two', 'a mapped id is never matched by substring');
  assert.equal(host.streamHost({ chatStream: { localHost: 'legacy-local' } }, 'local'), 'legacy-local');
  assert.equal(host.hostLabel({}, ''), 'Local');
});

test('configured names and colours win for the desktop id or its mapped machine; unknown colours do not', () => {
  const config = { chatStream: { hosts: ['local', 'remote'], hostMap: { remote: 'server' } },
    hostNames: { server: 'Build SERVER' }, hostColors: { server: 'orange' } };
  assert.equal(host.hostLabel(config, 'remote'), 'Build SERVER');
  assert.equal(host.hostColor(config, 'remote'), 'orange');
  config.hostNames.remote = 'Alias';
  config.hostColors.remote = 'red';
  assert.equal(host.hostLabel(config, 'remote'), 'Alias');
  assert.equal(host.hostColor(config, 'remote'), 'red');
  config.hostColors.remote = 'invalid-token';
  delete config.hostColors.server;
  assert.equal(host.hostColor(config, 'remote'), 'red', 'falls back to the roster palette slot');
  const shown = { localHostId: 'display', chatStream: { hostMap: { local: 'transport' } },
    hostColors: { display: 'red', transport: 'royal-blue' } };
  assert.equal(host.hostColor(shown, 'local'), 'red', 'the display identity owns the colour');
  shown.hostColors.local = 'orange';
  assert.equal(host.hostColor(shown, 'local'), 'orange');
});

test('unconfigured machines take the palette in roster order, each with its own sigil', () => {
  const hosts = ['local', 'workstation', 'build-box', 'desk', 'fifth'];
  const config = { chatStream: { hosts } };
  assert.deepEqual(hosts.map(id => host.hostColor(config, id)), ['forest-green', 'red', 'royal-blue', 'mauve', 'yellow']);
  assert.deepEqual(hosts.map(id => host.hostSigil(config, id)), ['djinni', 'sun', 'mage', 'flower', 'ibis']);
});

test('the Limits popover shows an idle machine as 0%, not as unknown', () => {
  const { document } = new JSDOM('').window;
  const view = renderLimitsView(document, { hosts: { one: { cpu_usage_pct: 0, sampled_at: new Date(1000).toISOString() } } },
    { now: () => 1000 });
  assert.equal(view.querySelector('.hrow:not(.hd) .num').textContent, '0%');
});

test('a chosen icon wins over the palette, and an unknown one does not', () => {
  const config = { chatStream: { hosts: ['local', 'other'], hostMap: { local: 'Studio' } } };
  assert.equal(host.hostSigil(config, 'local', undefined, { studio: 'owl' }), 'owl');
  assert.equal(host.hostSigil(config, 'other', undefined, { studio: 'owl', other: 'rune' }), 'sun');
});

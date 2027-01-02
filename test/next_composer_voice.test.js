'use strict';

// Synthetic devices, levels, clocks and daemon replies only: no microphone is opened.
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { mountComposer, VOICE_SAMPLE_MS } = require('../renderer/next/composer');
const { createBrowserRecorder } = require('../renderer/web_voice');

const flush = () => new Promise(resolve => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 8; i++) await flush(); };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

function fixture(t, { recorder, upload, transcribe, drafts, env: extra = {} } = {}) {
  const dom = new JSDOM('<div id="host"></div><div id="thread"></div>', { pretendToBeVisual: true });
  const document = dom.window.document;
  const timers = new Map();
  const calls = [];
  let now = 0, level = 0, ids = 0;
  const env = {
    isSecureContext: true, navigator: { mediaDevices: { getUserMedia() {} } }, performance: { now: () => now },
    crypto: { randomUUID: () => 'fixture-take' }, URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL() {} },
    setInterval(fn, ms) { timers.set(++ids, { fn, ms }); return ids; }, clearInterval(id) { timers.delete(id); }, ...extra,
  };
  const synthetic = {
    async start() { calls.push(['start']); },
    poll() { return { level, durationMs: now }; },
    async stop() { calls.push(['stop']); return { blob: new Blob(['synthetic'], { type: 'audio/wav' }), durationS: now / 1000 }; },
    async discard() { calls.push(['discard']); },
    setInterruptionHandler(handler) { synthetic.interrupt = handler; },
  };
  const cc = {
    async chatUploadBlob(payload) { calls.push(['upload', payload.dataBase64]); return upload ? upload() : { ok: true, blob_sha: 'a'.repeat(64) }; },
    async chatTranscribeBlob(payload) { calls.push(['transcribe', payload]); return transcribe ? transcribe() : { ok: true, text: 'recognized words' }; },
  };
  const chatStore = {
    getState: () => ({ sessions: [{ stream_id: 'fixture:chat', session_kind: 'session' }] }),
    sendTurn(streamId, text, attachments, options) { calls.push(['send', streamId, text, options.meta]); return 'optimistic-fixture'; },
  };
  const controller = mountComposer({ host: document.querySelector('#host'), transcript: document.querySelector('#thread'),
    streamId: 'fixture:chat', cc, chatStore, env, recorder: recorder || synthetic, ...(drafts && { drafts }) });
  t.after(async () => { await controller.dispose(); dom.window.close(); });
  const $ = selector => document.querySelector(selector);
  return {
    dom, document, calls, timers, controller, recorder: synthetic, $,
    $$: selector => [...document.querySelectorAll(selector)],
    named: name => calls.filter(call => call[0] === name),
    async start() { $('[data-next-mic]').click(); await settle(); },
    sample(value, elapsedMs) { level = value; now = elapsedMs ?? now + VOICE_SAMPLE_MS; for (const { fn } of [...timers.values()]) fn(); },
    async send() { $('[data-next-voice-send]').click(); await settle(); },
    hide(hidden) {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
      document.dispatchEvent(new dom.window.Event('visibilitychange'));
    },
  };
}

const heights = nodes => nodes.map(node => Number.parseFloat(node.style.height));

test('while recording, live bars follow the level and the message row is put away until discard', async t => {
  const u = fixture(t);
  await u.start();
  assert.equal(u.$('[data-next-controls]').hidden, true);
  for (const level of [.5, 1, 0, -1, 2, NaN]) u.sample(level);
  assert.deepEqual(heights(u.$$('[data-next-voice-panel] [data-next-voice-bar]')), [13, 26, 1, 1, 26, 1]);
  u.$('[data-next-voice-cancel]').click();
  await settle();
  assert.equal(u.$('[data-next-controls]').hidden, false);
  assert.equal(u.$('[data-next-voice-panel]').hidden, true);
  assert.equal(u.timers.size, 0);
  assert.equal(u.named('upload').length, 0);
});

test('a chat that was spoken to is marked, also after the take was discarded', async t => {
  const drafts = new Map(), u = fixture(t, { drafts });
  assert.ok(!drafts.get('fixture:chat')?.recorded);
  await u.start();
  assert.equal(drafts.get('fixture:chat').recorded, true);
  u.$('[data-next-voice-cancel]').click(); await settle();
  assert.equal(drafts.get('fixture:chat').recorded, true);
});

test('a second tap on send while the take is leaving sends it once', async t => {
  const u = fixture(t);
  await u.start();
  u.sample(.3, 1500);
  const send = u.$('[data-next-voice-send]');
  send.click(); send.click();
  await settle();
  assert.deepEqual(u.calls.map(call => call[0]), ['start', 'stop', 'upload', 'transcribe', 'send']);
  assert.deepEqual(u.named('send')[0].slice(1), ['fixture:chat', 'recognized words', { voice: { duration_s: 1.5 } }]);
});

test('the pending bubble draws the whole take, including what the live strip already dropped', async t => {
  const held = deferred();
  const u = fixture(t, { upload: () => held.promise });
  await u.start();
  for (let i = 0; i < 132; i++) u.sample(i < 22 ? 1 : 0);
  assert.equal(u.$('[data-next-voice-panel] [data-sample="0"]'), null);
  await u.send();
  assert.deepEqual(heights(u.$$('[data-next-voice-pending] [data-next-voice-bar]')),
    [...Array(4).fill(22), ...Array(18).fill(2)]);
});

test('a take with no samples still draws a low waveform', async t => {
  const held = deferred();
  const u = fixture(t, { upload: () => held.promise });
  await u.start();
  await u.send();
  assert.deepEqual(heights(u.$$('[data-next-voice-pending] [data-next-voice-bar]')), Array(22).fill(4));
});

for (const failure of ['upload', 'transcribe', 'empty']) test(`${failure} failure keeps the take; Retry reuses the audio and request and sends once`, async t => {
  let fail = true;
  const u = fixture(t, {
    upload: () => fail && failure === 'upload' ? { ok: false } : { ok: true, blob_sha: 'b'.repeat(64) },
    transcribe: () => !fail ? { ok: true, text: ' retried words ' }
      : failure === 'empty' ? { ok: true, text: '   ' } : { ok: false, error_code: 'backend_unavailable' },
  });
  await u.start();
  u.sample(.5, 2500);
  await u.send();
  assert.equal(u.$('[data-next-voice-status]').textContent, 'Failed to send');
  assert.match(u.$('.next-voice-error').textContent,
    { upload: /upload failed/i, transcribe: /unavailable/, empty: /Nothing was recognized/ }[failure]);
  assert.equal(u.named('send').length, 0);

  fail = false;
  const retry = u.$('[data-next-voice-retry]');
  retry.click(); retry.click();
  await settle();
  const uploads = u.named('upload');
  assert.equal(uploads.length, failure === 'upload' ? 2 : 1);
  assert.equal(new Set(uploads.map(call => call[1])).size, 1);
  assert.ok(u.named('transcribe').every(call => call[1].request_id === 'transcribe-fixture-take'
    && call[1].blob_sha === 'b'.repeat(64)));
  assert.equal(u.named('send').length, 1);
  assert.equal(u.named('send')[0][2], 'retried words');
  assert.equal(u.$('[data-next-voice-pending]'), null);
});

for (const stage of ['upload', 'transcribe']) test(`leaving the chat during ${stage} drops the take, and the late reply sends nothing`, async t => {
  const held = deferred();
  const u = fixture(t, { [stage]: () => held.promise });
  await u.start();
  u.sample(.4, 1300);
  await u.send();
  await u.controller.cancelRecording();
  assert.equal(u.$('[data-next-voice-pending]'), null);
  held.resolve(stage === 'upload' ? { ok: true, blob_sha: 'c'.repeat(64) } : { ok: true, text: 'late words' });
  await settle();
  assert.equal(u.named('send').length, 0);
  assert.equal(u.named('transcribe').length, stage === 'upload' ? 0 : 1);
});

test('hiding the tab ends the take once and marks where it was interrupted', async t => {
  const u = fixture(t);
  await u.start();
  u.sample(.6, 65000);
  const held = deferred();
  u.recorder.stop = async () => { u.calls.push(['stop']); await held.promise; return { blob: new Blob(['x'], { type: 'audio/wav' }), durationS: 65 }; };
  u.hide(true); u.hide(true);
  await settle();
  assert.equal(u.named('stop').length, 1);
  held.resolve();
  await settle();
  assert.equal(u.named('send').length, 1);
  assert.equal(u.named('send')[0][1], 'fixture:chat');
});

test('an interrupted take is labelled with its length while it is on its way', async t => {
  const held = deferred();
  const u = fixture(t, { upload: () => held.promise });
  await u.start();
  u.sample(.6, 65000);
  u.hide(true);
  await settle();
  assert.equal(u.$('.next-voice-interrupted').textContent, 'interrupted at 1:05');
  assert.equal(u.timers.size, 0);
});

test('cancelling while the microphone is still starting releases it and records nothing', async t => {
  const started = deferred();
  const u = fixture(t);
  u.recorder.start = () => started.promise;
  await u.start();
  u.$('[data-next-voice-cancel]').click();
  await settle();
  started.resolve();
  await settle();
  assert.equal(u.named('discard').length, 1);
  assert.equal(u.named('stop').length, 0);
  assert.equal(u.named('upload').length, 0);
  assert.equal(u.controller.snapshot().voicePhase, 'idle');
});

test('discarding while the recorder is still stopping keeps the microphone held until it has stopped', async t => {
  const stopped = deferred();
  const u = fixture(t);
  u.recorder.stop = () => stopped.promise;
  await u.start();
  await u.send();
  await u.controller.cancelRecording();
  assert.equal(u.$('[data-next-mic]').disabled, true);
  await u.controller.cancelRecording();
  await u.start();
  assert.equal(u.named('start').length, 1);
  stopped.resolve({ blob: new Blob(['late'], { type: 'audio/wav' }), durationS: 1 });
  await settle();
  assert.equal(u.$('[data-next-mic]').disabled, false);
  assert.equal(u.controller.snapshot().voicePhase, 'idle');
  assert.equal(u.named('upload').length, 0);
});

function audio({ mp4 = true, analyser } = {}) {
  const events = new EventTarget();
  const released = { tracks: 0, contexts: 0, analysers: 0 };
  let sample = 0, now = 0, mediaRecorder;
  const track = { readyState: 'live', addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events), stop() { released.tracks++; this.readyState = 'ended'; } };
  class AudioContext {
    sampleRate = 16000; destination = {};
    async resume() {}
    async close() { released.contexts++; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createAnalyser() {
      return analyser ? analyser() : { fftSize: 0, getFloatTimeDomainData(buffer) { buffer.fill(sample); }, disconnect() { released.analysers++; } };
    }
    createScriptProcessor() { return { connect() {}, disconnect() {} }; }
  }
  class MediaRecorder {
    static isTypeSupported(type) { return mp4 && type === 'audio/mp4'; }
    state = 'inactive';
    constructor() { mediaRecorder = this; }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.ondataavailable({ data: new Blob(['synthetic']) }); this.onstop(); }
  }
  const env = { AudioContext, MediaRecorder, performance: { now: () => now },
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } } };
  return { recorder: createBrowserRecorder(env), released,
    level(value, at) { sample = value; now = at; },
    finish() { mediaRecorder.stop(); },
    end() { track.readyState = 'ended'; events.dispatchEvent(new Event('ended')); } };
}

for (const mp4 of [true, false]) test(`the ${mp4 ? 'MP4' : 'WAV'} recorder meters -60..0 dB as 0..1 and releases the whole audio graph`, async () => {
  const u = audio({ mp4 });
  await u.recorder.start();
  for (const [value, level] of [[0, 0], [.001, 0], [.01, 1 / 3], [.1, 2 / 3], [1, 1]]) {
    u.level(value, 1234);
    const reading = u.recorder.poll();
    assert.ok(Math.abs(reading.level - level) < 1e-6, `sample ${value}: ${reading.level}`);
    assert.equal(reading.durationMs, 1234);
  }
  assert.equal((await u.recorder.stop()).blob.type, mp4 ? 'audio/mp4' : 'audio/wav');
  assert.deepEqual(u.released, { tracks: 1, contexts: 1, analysers: 1 });
});

test('a meter that cannot start gives the microphone back', async () => {
  const u = audio({ analyser: () => { throw new Error('Synthetic meter failure'); } });
  await assert.rejects(u.recorder.start(), /Synthetic meter failure/);
  assert.deepEqual(u.released, { tracks: 1, contexts: 1, analysers: 0 }, 'released before any discard');
  await u.recorder.discard();
  assert.deepEqual(u.released, { tracks: 1, contexts: 1, analysers: 0 });
});

for (const mode of ['MP4', 'WAV', 'already-ended MP4']) test(`a microphone that goes away ends the ${mode} take and sends it once`, async t => {
  const device = audio({ mp4: mode !== 'WAV' });
  const u = fixture(t, { recorder: device.recorder });
  await u.start();
  device.level(.1, 7123);
  if (mode === 'already-ended MP4') device.finish();
  device.end();
  await settle();
  device.end();
  await settle();
  assert.equal(u.named('send').length, 1);
  assert.equal(u.timers.size, 0);
  assert.deepEqual(device.released, { tracks: 1, contexts: 1, analysers: 1 });
});

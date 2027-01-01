'use strict';

// The whole page over a fake host: where a question is comes with the lane list, in the snapshot and in every push.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, assistant, chat, settle } = require('./helpers/next_real_shell');

const SPEC = 'spec_demo__mooring';
const lane = name => ({ lane_id: `lane-${name}`, title: `Lane ${name}`, state: 'active', version: 1, detail_revision: 'a'.repeat(64),
  members: [], members_total: 9, goals: [], goals_total: 0 });
const list = (places, extra = {}) => ({ lanes: [lane('quay'), lane('mill')], ...(places === undefined ? {} : { question_places: places }), ...extra });
const at = name => ({ [SPEC]: { lane_id: `lane-${name}`, goal_id: 'goal', goal_title: 'North pier', title: 'Mooring' } });
const question = { question_id: 'q-one', title: 'Which rope?', body: 'Pick one.', producer_stream_id: 'fixture:a', spec_id: SPEC, state: 'open',
  response_mode: 'single_choice', options: [{ label: 'Yes', value: 'yes' }] };
const promptList = async () => ({ ok: true, questions: [{ ...question, notification_id: 'notice-one', envelope: question }] });

test('a question follows the pushed lane lists, and a list that comes while a reconnect still settles a message counts', async t => {
  const reads = [], probes = [], sends = [];
  let connection = { epoch: 1, open: true }, lanes = list(at('quay')), version = 1;
  const sessions = [assistant, chat('a')];
  const app = openApp(t, { sessions, cc: {
    promptList,
    webConnectionState: () => connection,
    getChatStreamState: async () => ({ connected: true, state_version: version, sessions, events: [], work_lanes: lanes }),
    requestStreamEvents: args => (args.limit === 1 ? new Promise(resolve => probes.push(resolve)) : Promise.resolve({ ok: true })),
    chatSendCorrelated: () => new Promise((resolve, reject) => sends.push({ resolve, reject })),
    chatSendReceipt: async () => ({ ok: false, error: 'unavailable' }),
    workLanesShow: async laneId => { reads.push(laneId); throw new Error('no lane is asked'); },
  } });
  await settle(); app.open('fixture:a'); await settle();
  app.frame({ type: 'notification', notification: { notification_id: 'notice-one', producer: 'agent_question.v1', title: question.title, state: 'open', question } });
  await settle();
  const heading = () => app.$('[data-testid="next-question-heading-q-one"]')?.textContent || app.$('[data-testid="next-question-row-q-one"] .nq-row-source')?.textContent || null;
  app.$('.questions-face .nq-back')?.click(); await settle();
  assert.equal(heading(), 'Lane quay · North pier', 'from the snapshot');
  const push = places => { app.frame({ type: 'work_lanes.inventory', ...list(places) }); return settle(); };
  await push(at('mill'));
  assert.equal(heading(), 'Lane mill · North pier');
  await push({});
  assert.equal(heading(), null, 'in no lane');
  await push(at('mill'));
  await push(null);
  assert.equal(heading(), 'Lane mill · North pier', 'a service that does not know yet changes nothing');

  app.store.sendTurn('fixture:a', 'Synthetic lost message'); await settle();
  connection = { epoch: 1, open: false };
  app.disconnect({ epoch: 1 });
  sends[0].reject(Object.assign(new app.window.Error('pentacle web host connection lost'), { code: 'pentacle_web_host_connection_lost', webEpoch: 1 }));
  await settle();
  connection = { epoch: 2, open: true }; version = 2; lanes = list(at('mill'));
  app.reconnect({ epoch: 2 });
  await settle();
  assert.equal(probes.length, 1, 'the reconnect still settles the lost message');
  await push(at('quay'));
  assert.equal(heading(), 'Lane quay · North pier', 'the only list that says so is not lost');
  probes[0]({ ok: true }); await settle();
  assert.equal(heading(), 'Lane quay · North pier');
  assert.deepEqual(reads, []);
});

test('after a reconnect a push that comes before the snapshot does not count', async t => {
  let connection = { epoch: 1, open: true }, answer = null, version = 1;
  const sessions = [assistant, chat('a')];
  const state = name => ({ connected: true, state_version: version, sessions, events: [], work_lanes: list(at(name)) });
  let pending = null;
  const app = openApp(t, { sessions, cc: {
    promptList,
    webConnectionState: () => connection,
    getChatStreamState: () => (pending ? new Promise(resolve => { answer = () => resolve(state('mill')); }) : Promise.resolve(state('quay'))),
  } });
  await settle();
  app.frame({ type: 'notification', notification: { notification_id: 'notice-one', producer: 'agent_question.v1', title: question.title, state: 'open', question } });
  await settle(); app.$('.questions-face .nq-back')?.click(); await settle();
  const source = () => app.$('[data-testid="next-question-row-q-one"] .nq-row-source')?.textContent || null;
  assert.equal(source(), 'Lane quay · North pier');
  connection = { epoch: 2, open: true }; version = 2; pending = true;
  app.reconnect({ epoch: 2 }); await settle();
  app.frame({ type: 'work_lanes.inventory', ...list({}) }); await settle();
  assert.equal(source(), 'Lane quay · North pier');
  answer(); await settle();
  assert.equal(source(), 'Lane mill · North pier');
});

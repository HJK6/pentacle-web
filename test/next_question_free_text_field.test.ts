'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { createQuestions } = require('../renderer/next/questions');

const flush = () => new Promise(resolve => setImmediate(resolve));

for (const allowCustom of [true, false]) {
  test(`a free text question is answered in a named field and sends only its words (custom ${allowCustom})`, async t => {
    const dom = new JSDOM('<!doctype html><div id="list"></div>');
    const { document, Event } = dom.window;
    const calls = [];
    const questions = createQuestions({ document, receiptMs: 50,
      cc: { notificationResolve: async (...args) => { calls.push(args); return { ok: true }; } },
      notifications: [{ notification_id: 'notice-free', producer: 'agent_question.v1', state: 'open',
        title: 'Free question', body: 'Describe it', actions: [],
        question: { question_id: 'free', state: 'open', producer_stream_id: 'fixture:a',
          response_mode: 'free_text', allow_custom: allowCustom, options: [] } }] });
    t.after(() => { questions.dispose(); dom.window.close(); });
    questions.mountList(document.getElementById('list'));
    const field = document.querySelector('.next-question-own');
    const send = document.querySelector('.next-question-send');
    assert.equal(field?.getAttribute('aria-label'), 'Your own answer');
    const type = value => { field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); };
    type('   ');
    assert.equal(send.disabled, true);
    send.click();
    type('first line\nsecond line');
    assert.equal(send.disabled, false);
    send.click();
    await flush();
    assert.deepEqual(calls.map(call => call[2]), [{ text: 'first line\nsecond line', submit: true }]);
  });
}

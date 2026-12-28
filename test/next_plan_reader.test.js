'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require('jsdom');

const bytes = fs.readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'plan_fixtures_v1.json'));
const fixtures = JSON.parse(bytes);
const reader = '.question-plan-reader';
const action = name => '[data-plan-action="' + name + '"]';

function open(t, example = 'all') {
  const { window } = new JSDOM('<section><main></main><aside><form><input><button>Choose</button></form></aside></section>');
  let dispose;
  t.after(() => { try { dispose?.(); } finally { window.close(); } });
  const { document } = window;
  const frame = document.querySelector('section');
  const home = document.querySelector('aside');
  const form = home.querySelector('form');
  const input = form.querySelector('input');
  const button = form.querySelector('button');
  input.value = 'my draft';
  const events = [];
  form.onsubmit = event => { event.preventDefault(); events.push('submit'); };
  // Scroll geometry is exercised by the browser scenarios.
  window.HTMLElement.prototype.scrollIntoView = function () {};
  const plan = Object.freeze({ questionId: fixtures.first.question_id, ...fixtures.examples[example] });
  const title = fixtures.first.envelope.title;
  const modulePath = path.join(__dirname, '..', 'renderer', 'next', 'question_plan_reader.js');
  const mountPlanReader = fs.existsSync(modulePath) && require(modulePath).mountPlanReader;
  assert.equal(typeof mountPlanReader, 'function', 'the owning frame must be able to open a full plan');
  dispose = mountPlanReader({
    document, frame, plan, title,
    mountCard(slot) {
      events.push('mount');
      slot.append(form);
      return () => {
        assert.ok(slot.isConnected, 'restore the live card before removing its slot');
        home.append(form);
        events.push('restore');
      };
    },
    onAnswer() { events.push('answer'); button.focus(); },
    onClose() { events.push('back'); dispose(); },
  });
  const root = frame.querySelector(reader);
  assert.ok(root);
  assert.equal(frame.querySelectorAll(reader).length, 1);
  const scroller = root.querySelector('.question-plan-reader-scroll');
  assert.ok(scroller?.contains(form));
  assert.ok(root.textContent.includes(title));
  const body = scroller.querySelector('.rv-body');
  assert.ok(body);
  return { document, frame, home, form, input, button, root, body, events, dispose };
}

test('the reader uses the same plan examples as the service', () => {
  assert.equal(createHash('sha256').update(bytes).digest('hex'), '78f4f333c7bf03cb7dc2e8f6d52f8f40d22614f299e4d49164ef2ea8b7a4407d');
});

test('the full plan and one original question occupy the owning frame', t => {
  const { frame, form, body, events } = open(t);
  assert.equal(frame.querySelectorAll('form').length, 1);
  assert.equal(frame.querySelector('form'), form);
  assert.deepEqual(events, ['mount']);
  assert.equal(body.querySelector('h1')?.textContent, 'Trail map');
  assert.equal(body.querySelector('h2')?.textContent, 'Steps');
  assert.equal(body.querySelector('strong')?.textContent, 'Decision');
  assert.match(body.textContent, /export the café map/);
  const lines = selector => [...body.querySelectorAll(selector)].map(node => node.textContent.trim());
  assert.deepEqual(lines('ol li'), ['Check labels.', 'Send proof.']);
  assert.deepEqual(lines('ul li'), ['North loop', 'South loop']);
  assert.deepEqual(lines('table th'), ['Area', 'Owner']);
  assert.deepEqual(lines('table td'), ['Café', 'Jo', 'Ridge', 'Kim']);
});

test('Answer focuses the existing choices and Back restores the draft without sending', t => {
  const { document, frame, home, form, input, button, root, events } = open(t);
  input.value += ' in reader';
  root.querySelector(action('answer')).click();
  assert.deepEqual(events, ['mount', 'answer']);
  assert.equal(document.activeElement, button);
  root.querySelector(action('back')).click();
  assert.deepEqual(events, ['mount', 'answer', 'back', 'restore']);
  assert.equal(home.querySelector('form'), form);
  assert.equal(frame.querySelector(reader), null);
  assert.equal(input.value, 'my draft in reader');
});

test('a withdrawn plan releases the original card exactly once and retires old controls', t => {
  const { home, form, root, events, dispose } = open(t, 'short');
  const answer = root.querySelector(action('answer'));
  const back = root.querySelector(action('back'));
  dispose();
  dispose();
  answer.click();
  back.click();
  assert.equal(home.querySelector('form'), form);
  assert.equal(root.isConnected, false);
  assert.deepEqual(events, ['mount', 'restore']);
});

test('the end of the maximum plan remains available', t => {
  const { body } = open(t, 'maximum');
  assert.match(body.textContent.trimEnd(), /End 🗺️$/);
});

test('the reader keeps distinct Unicode sequences in the plan', t => {
  const { body } = open(t, 'unicode');
  assert.equal(body.textContent.trim(), fixtures.examples.unicode.markdown.trim());
});

test('wide tables retain the last cell', t => {
  const { body } = open(t, 'wide');
  assert.equal(body.querySelectorAll('th').length, 7);
  assert.equal(body.querySelector('tbody td:last-child')?.textContent.trim(), 'Cross the river at the stone bridge');
});

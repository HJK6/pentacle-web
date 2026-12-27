'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { modelAndEffort } = require('../renderer/next/chat_status');

test('a chat header names each catalog model family, and shows an id it cannot read as it is', () => {
  for (const [model, label] of [
    ['claude-opus-4-8', 'Opus 4.8'], ['claude-opus-5', 'Opus 5'], ['claude-sonnet-5-5', 'Sonnet 5.5'],
    ['claude-fable-5-1', 'Fable 5.1'], ['claude-haiku-5-5', 'Haiku 5.5'],
    ['gpt-5.6-sol', '5.6 Sol'], ['gpt-6-astra', '6 Astra'], ['gpt-6.1-terra', '6.1 Terra'],
    ['gemini-2-pro', 'Gemini 2 Pro'], ['gemini-3.1-pro-preview', 'Gemini 3.1 Pro Preview'],
    ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash Lite'],
    ['auto', 'Cursor Auto'], ['cursor-auto', 'Cursor Auto'],
    ['claude-opus', 'claude-opus'], ['gpt-', 'gpt-'],
  ]) assert.equal(modelAndEffort({ model }), label, model);
  assert.equal(modelAndEffort({ model: '' }), '');
});

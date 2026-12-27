'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { createReadingWidth } = require('../renderer/next/reading_width');

test('an unreadable stored width shows the default and is left as stored', () => {
  for (const stored of ['', 'wide', '12a', '2401', '{"chatWidth":"wide"}']) {
    const { window } = new JSDOM('', { url: 'https://fixture.invalid' });
    window.localStorage.setItem('pentacle.next.read', stored);
    const width = createReadingWidth(window.document.documentElement, window.localStorage);
    assert.equal(width.width, 720, stored);
    assert.equal(window.document.documentElement.style.getPropertyValue('--read'), '720px');
    assert.equal(window.localStorage.getItem('pentacle.next.read'), stored);
    window.close();
  }
});

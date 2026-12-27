const test = require('node:test');
const assert = require('node:assert/strict');

const { filterSidebarSessions, nextChatStreamSessions } = require('../renderer/sidebar_filter');

function visibleNames(sessions) {
  return filterSidebarSessions(sessions).map((session) => session.session_name || session.name);
}

test('sidebar removes a closed row when the next daemon inventory omits it', () => {
  const before = [
    { host: 'alpha', session_name: 'claude-alpha-keep', visibility: 'default' },
    { host: 'alpha', session_name: 'claude-alpha-delete', visibility: 'default' },
  ];
  const after = nextChatStreamSessions(before, {
    sessions: [{ host: 'alpha', session_name: 'claude-alpha-keep', visibility: 'default' }],
  });

  assert.deepEqual(visibleNames(before), ['claude-alpha-keep', 'claude-alpha-delete']);
  assert.deepEqual(visibleNames(after), ['claude-alpha-keep']);
});

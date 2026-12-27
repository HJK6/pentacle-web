const test = require('node:test');
const assert = require('node:assert/strict');

const {
  computeBusyBannerState,
  shouldRenderAlwaysOnUi,
  shouldShowAlwaysOn,
  computeSilentState,
  computeAnswerWindowState,
  computeMicPanelView,
} = require('../renderer/mic-state');

test('test_busy_banner_state_other_caller', () => {
  assert.deepEqual(computeBusyBannerState({
    status: { mode: 'clipboard', caller: 'alpha' },
    localHostId: 'bravo',
  }), {
    visible: true,
    mode: 'clipboard',
    caller: 'alpha',
    pausedMode: null,
    pausedCaller: null,
    lastError: null,
  });
});

test('test_busy_banner_state_self_caller', () => {
  assert.deepEqual(computeBusyBannerState({
    status: { mode: 'clipboard', caller: 'bravo' },
    localHostId: 'bravo',
  }), {
    visible: false,
    mode: 'clipboard',
    caller: 'bravo',
    pausedMode: null,
    pausedCaller: null,
    lastError: null,
  });
});

test('test_busy_banner_hidden_when_other_caller_is_always_on', () => {
  // The sample mic service auto-starts always-on at boot. Because the service
  // auto-pauses always-on for any incoming clipboard/meeting, this is not
  // a blocking state for the local user, so the banner stays hidden.
  assert.deepEqual(computeBusyBannerState({
    status: { mode: 'on', caller: 'alpha' },
    localHostId: 'bravo',
  }), {
    visible: false,
    mode: 'on',
    caller: 'alpha',
    pausedMode: null,
    pausedCaller: null,
    lastError: null,
  });
});

test('test_busy_banner_hidden_when_mode_off', () => {
  assert.deepEqual(computeBusyBannerState({
    status: { mode: 'off', caller: null },
    localHostId: 'bravo',
  }), {
    visible: false,
    mode: 'off',
    caller: null,
    pausedMode: null,
    pausedCaller: null,
    lastError: null,
  });
});

test('test_busy_banner_state_paused_mode_secondary_line', () => {
  // bravo is in clipboard mode on the shared server; delta's renderer
  // sees mode=clipboard caller=bravo paused_mode=on paused_caller=alpha.
  // Banner shows because mode=clipboard is blocking; pausedMode propagates so
  // the renderer can append "always-on paused — alpha" line.
  const result = computeBusyBannerState({
    status: {
      mode: 'clipboard',
      caller: 'bravo',
      paused_mode: 'on',
      paused_caller: 'alpha',
    },
    localHostId: 'delta',
  });
  assert.equal(result.visible, true);
  assert.equal(result.pausedMode, 'on');
  assert.equal(result.pausedCaller, 'alpha');
});

test('test_busy_banner_state_resume_failed', () => {
  assert.deepEqual(computeBusyBannerState({
    status: { mode: 'off', last_error: 'always_on_resume_failed: device gone' },
    localHostId: 'bravo',
  }), {
    visible: false,
    mode: 'off',
    caller: null,
    pausedMode: null,
    pausedCaller: null,
    lastError: 'always_on_resume_failed: device gone',
  });
});

test('test_should_show_always_on_true', () => {
  assert.equal(shouldShowAlwaysOn({ alwaysOnEnabled: true }), true);
});

test('test_should_show_always_on_false', () => {
  assert.equal(shouldShowAlwaysOn({ alwaysOnEnabled: false }), false);
});

test('test_should_render_always_on_ui_true', () => {
  assert.equal(shouldRenderAlwaysOnUi({
    status: { mode: 'on' },
    alwaysOnEnabled: true,
  }), true);
});

test('test_should_render_always_on_ui_false_when_disabled', () => {
  assert.equal(shouldRenderAlwaysOnUi({
    status: { mode: 'on' },
    alwaysOnEnabled: false,
  }), false);
});

test('test_should_render_always_on_ui_false_when_mode_off', () => {
  assert.equal(shouldRenderAlwaysOnUi({
    status: { mode: 'off' },
    alwaysOnEnabled: true,
  }), false);
});

test('test_silent_state_on_with_source', () => {
  assert.deepEqual(computeSilentState({ status: { speaker: { silent: true, silent_source: 'voice', silent_changed_at: 123.5 } } }),
    { on: true, source: 'voice', changedAt: 123.5, label: 'Silent mode on' });
});

test('test_silent_state_off_default', () => {
  assert.deepEqual(computeSilentState({ status: { speaker: {} } }),
    { on: false, source: null, changedAt: null, label: 'Silent mode off' });
});

test('test_answer_window_waiting_and_cleared', () => {
  assert.deepEqual(computeAnswerWindowState({ status: { speaker: { answer_window: { waiting: true, ready: true, conversation_id: 'C', line_id: 'L', expires_in: 18 } } } }),
    { waiting: true, ready: true, conversationId: 'C', lineId: 'L', expiresIn: 18 });
  assert.deepEqual(computeAnswerWindowState({ status: { speaker: { answer_window: { waiting: false } } } }),
    { waiting: false, ready: false, conversationId: null, lineId: null, expiresIn: null });
});

test('test_mic_panel_view_answer_window_and_silent', () => {
  const waiting = computeMicPanelView({ status: { speaker: { answer_window: { waiting: true, ready: true } } } });
  assert.equal(waiting.answerWindow.waiting, true);
  assert.match(waiting.answerWindow.text, /say over/i);
  const cleared = computeMicPanelView({ status: { speaker: { answer_window: { waiting: false } } } });
  assert.equal(cleared.answerWindow.waiting, false);
  assert.equal(cleared.answerWindow.text, '');
  const off = computeMicPanelView({ status: { speaker: { silent: false } } });
  assert.deepEqual({ on: off.silent.on, label: off.silent.label, nextOn: off.silent.nextOn }, { on: false, label: 'Silent', nextOn: true });
  const on = computeMicPanelView({ status: { speaker: { silent: true } } });
  assert.deepEqual({ on: on.silent.on, label: on.silent.label, nextOn: on.silent.nextOn }, { on: true, label: 'Silent: On', nextOn: false });
});

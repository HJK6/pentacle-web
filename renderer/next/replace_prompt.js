'use strict';

const { NOT_RECORDED } = require('./question_voice');

const MIC = '<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11v1a7 7 0 0 0 14 0v-1M12 19v3"/></svg>';
const DONE = '<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

// The optional prompt, typed or spoken. It stays mounted while the choices above it change.
function mountReplacePrompt(doc, { value = '', onDraft = () => {}, dictation }, refresh) {
  const element = doc.createElement('div'); element.className = 'replace-prompt';
  const field = doc.createElement('textarea'); field.rows = 1;
  field.placeholder = 'Optional prompt'; field.setAttribute('aria-label', 'Optional prompt');
  field.value = value;
  const mic = doc.createElement('button'); mic.type = 'button';
  const status = doc.createElement('span'); status.setAttribute('role', 'status');
  element.append(field, mic, status);
  let take = null, busy = false, disabled = false, disposed = false;
  function paint() {
    const label = take ? 'Finish dictation' : 'Dictate prompt';
    mic.title = label; mic.setAttribute('aria-label', label);
    mic.innerHTML = take ? DONE : MIC;
    mic.classList.toggle('active', !!take);
    mic.disabled = disabled || busy || !dictation?.supported();
    field.disabled = disabled;
    refresh();
  }
  function cancel() {
    const previous = take;
    take = null; busy = false;
    void previous?.cancel();
    if (!disposed) paint();
  }
  field.addEventListener('input', () => onDraft(field.value));
  mic.onclick = async () => {
    if (busy || disabled || disposed) return;
    const finish = !!take, mine = take ||= dictation.take(cancel);
    status.textContent = ''; busy = true; paint();
    try {
      if (!finish) { await mine.start(); return; }
      const words = await mine.stop();
      if (take !== mine) return;
      if (words) { field.value = [field.value.trimEnd(), words].filter(Boolean).join(' '); onDraft(field.value); }
      take = null;
    } catch {
      if (take !== mine) return;
      status.textContent = NOT_RECORDED;
      cancel();
    } finally { if (!disposed && (take === mine || !take)) { busy = false; paint(); } }
  };
  const hide = () => { if (doc.hidden && take) cancel(); };
  doc.addEventListener('visibilitychange', hide);
  return { element, value: () => field.value, recording: () => !!take,
    setDisabled(next) { if (disabled !== next) { disabled = next; paint(); } }, paint,
    destroy() { disposed = true; doc.removeEventListener('visibilitychange', hide); cancel(); } };
}
module.exports = { mountReplacePrompt };

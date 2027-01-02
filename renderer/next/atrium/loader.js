'use strict';

// Only this loader is in the workspace bundle. Reuse one pending load even
// when the user leaves the card and immediately reopens it.
let pending;
function request() {
  const script = document.createElement('script');
  const style = document.createElement('link');
  script.src = ATRIUM_SCRIPT;
  style.rel = 'stylesheet';
  style.href = ATRIUM_STYLE;
  let timer;
  const loaded = [script, style].map(
    (tag) =>
      new Promise((resolve, reject) => {
        tag.onload = resolve;
        tag.onerror = reject;
      }),
  );
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(reject, 60000);
  });
  document.head.append(style, script);
  return Promise.race([Promise.all(loaded), timeout])
    .then(() => {
      if (!window.PentacleAtrium?.mountAtrium) throw new Error('Missing dashboard');
      return window.PentacleAtrium;
    })
    .catch((error) => {
      pending = null;
      style.remove();
      script.remove();
      throw error;
    })
    .finally(() => clearTimeout(timer));
}

function loadAtrium(card, options) {
  let closed = false,
    release;
  const body = card.querySelector('.hosted-body');
  function load() {
    body.replaceChildren();
    pending ||= request();
    pending
      .then((api) => {
        if (!closed) release = api.mountAtrium(card, options);
      })
      .catch(() => {
        if (closed) return;
        const again = document.createElement('button');
        again.textContent = 'Try again';
        again.onclick = load;
        body.replaceChildren(again);
      });
  }
  load();
  return () => {
    closed = true;
    release?.();
    body.replaceChildren();
  };
}
module.exports = { loadAtrium };

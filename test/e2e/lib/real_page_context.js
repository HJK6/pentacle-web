'use strict';

const WebSocket = require('ws');

const open = (url, Socket) => new Promise((resolve, reject) => {
  const socket = new Socket(url, { perMessageDeflate: false });
  socket.once('open', () => resolve(socket));
  socket.once('error', reject);
});
const getJson = url => fetch(url).then(response => response.json());

// A new page in its own browser context, so no storage, page or init script is
// carried from one scenario to the next. close() disposes the context.
async function freshPage({ cdp, port, initScript, Socket = WebSocket, fetchJson = getJson }) {
  const version = await fetchJson(`http://127.0.0.1:${port}/json/version`);
  const browser = new cdp.CdpSession(await open(version.webSocketDebuggerUrl, Socket), {});
  let browserContextId;
  let session;
  const close = async () => {
    session?.close();
    try { if (browserContextId) await browser.send('Target.disposeBrowserContext', { browserContextId }); }
    finally { browser.close(); }
  };
  try {
    ({ browserContextId } = await browser.send('Target.createBrowserContext'));
    const { targetId } = await browser.send('Target.createTarget',
      { url: 'about:blank', browserContextId, newWindow: true, width: 1600, height: 1000 });
    const target = (await cdp.listTargets(port)).find(row => row.id === targetId);
    if (!target) throw new Error('the new page is not listed');
    session = new cdp.CdpSession(await open(target.webSocketDebuggerUrl, Socket), target);
    await session.enable();
    if (initScript) await session.send('Page.addScriptToEvaluateOnNewDocument', { source: initScript });
    return { session, browserContextId, close };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = { freshPage };

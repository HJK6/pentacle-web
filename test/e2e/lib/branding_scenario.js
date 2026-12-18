'use strict';
const { readViewport, clearAndSettle } = require('./viewport_settle');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '../../..');
const MASTER = '70a5e492f68f0300f8405025435637065e254fda99e2e681419fb9005a667681';
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const mimeEssence = value => String(value || '').split(';', 1)[0].trim().toLowerCase();

async function waitForDocument(page, url, cdp) {
  for (let i = 0; i < 100; i++) {
    try {
      const state = await page.eval('({href:location.href,ready:document.readyState,pending:!!window.__brandingNavigationPending})');
      if (state.href === url && state.ready === 'complete' && !state.pending) return state.href;
    } catch (error) {
      if (!/Execution context was destroyed|Cannot find context/.test(error.message)) throw error;
    }
    await cdp.sleep(100);
  }
  throw new Error(`HARNESS_ERROR: branding document did not load: ${url}`);
}

// Real browser decoding/network bytes and Chrome's selected favicon metadata.
// Installed Windows app/shortcut caches require their separate release proof.
async function branding(ctx) {
  const { session, report, cdp, cdpPort, url } = ctx;
  const observations = { assets: [], layouts: [], auxiliary: [], fallbackRequests: [] };
  const baseline = await readViewport(session);
  const network = raw => {
    const message = JSON.parse(String(raw));
    if (message.method === 'Network.requestWillBeSent' && /\/favicon\.ico(?:\?|$)/.test(message.params.request.url)) {
      observations.fallbackRequests.push(message.params.request.url);
    }
  };
  session.ws.on('message', network);
  await session.send('Network.enable');
  let primaryError;
  try {
    // Observe a complete main-page navigation, including its initial favicon.
    await session.eval('window.__brandingNavigationPending = true');
    await session.send('Page.navigate', { url });
    await waitForDocument(session, url, cdp);
    report.ok('approved mobile launcher derivative is unchanged', sha(fs.readFileSync(path.join(ROOT, 'renderer/assets/mobile-launcher-source.png'))) === MASTER);
    const links = await session.eval(`[...document.querySelectorAll('link[rel="icon"],link[rel="apple-touch-icon"],link[rel="manifest"]')].map(l => ({rel:l.rel,url:l.href}))`);
    report.ok('page declares favicon, touch icon and manifest', ['icon', 'apple-touch-icon', 'manifest'].every(rel => links.some(l => l.rel === rel)));
    const manifestLink = links.find(l => l.rel === 'manifest');
    const manifest = await session.eval(`fetch(${JSON.stringify(manifestLink.url)}).then(r => r.json())`);
    report.ok('manifest starts at the default and preserves all four icon purposes', manifest.name === 'Pentacle' && manifest.short_name === 'Pentacle'
      && manifest.scope === '/' && manifest.start_url === '/' && manifest.icons.length === 4
      && manifest.icons.filter(i => i.purpose === 'maskable').length === 2, manifest);
    const resources = [...links, ...manifest.icons.map(icon => ({ ...icon, url: new URL(icon.src, manifestLink.url).href }))];
    report.ok('manifest MIME comparison rejects application/json', mimeEssence('application/json; charset=utf-8') !== 'application/manifest+json');
    for (const resource of resources) {
      const fetched = await session.eval(`(async () => {
        const response = await fetch(${JSON.stringify(resource.url)});
        const blob = await response.blob();
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let dimensions = null;
        if (blob.type.split(';', 1)[0].trim().toLowerCase() === 'image/png') { const image = await createImageBitmap(blob); dimensions = [image.width, image.height]; image.close(); }
        return {status:response.status,mime:blob.type,contentType:response.headers.get('content-type'),bytes:Array.from(bytes),dimensions};
      })()`);
      const relative = new URL(resource.url).pathname.slice(1);
      const source = fs.readFileSync(path.join(ROOT, 'renderer', relative));
      const built = fs.readFileSync(path.join(ROOT, 'renderer/dist/web', relative));
      const mime = mimeEssence(fetched.contentType);
      const record = { ...resource, status: fetched.status, mime, blobType: fetched.mime, contentType: fetched.contentType, dimensions: fetched.dimensions,
        sourceSha256: sha(source), builtSha256: sha(built), browserSha256: sha(Buffer.from(fetched.bytes)) };
      observations.assets.push(record);
      report.ok(`browser bytes match source and build: ${relative}`, record.status === 200 && record.sourceSha256 === record.builtSha256 && record.builtSha256 === record.browserSha256, record);
      if (resource.rel === 'manifest') report.ok('manifest MIME is correct', mime === 'application/manifest+json', record);
      else {
        const expected = resource.sizes ? resource.sizes.split('x').map(Number) : resource.rel === 'icon' ? [64, 64] : [180, 180];
        report.ok(`browser decodes declared PNG dimensions: ${relative}`, mime === 'image/png' && JSON.stringify(fetched.dimensions) === JSON.stringify(expected), record);
      }
    }
    observations.manifest = await session.send('Page.getAppManifest');
    report.ok('Chrome parses the selected manifest without errors', observations.manifest.url === manifestLink.url && observations.manifest.errors.length === 0, observations.manifest);
    const favicon = links.find(l => l.rel === 'icon').url;
    const selectedFavicon = async targetSession => {
      let target;
      for (let i = 0; i < 30; i++) {
        target = (await cdp.listTargets(cdpPort)).find(t => t.id === targetSession.target.id);
        if (target?.faviconUrl === favicon) break;
        await cdp.sleep(100);
      }
      return target?.faviconUrl;
    };
    observations.faviconUrl = await selectedFavicon(session);
    report.ok('Chrome selects the approved favicon URL', observations.faviconUrl === favicon, observations.faviconUrl);

    report.ok('declared icons avoid the browser favicon.ico fallback', observations.fallbackRequests.length === 0, observations.fallbackRequests);
  } catch (error) { primaryError = error; throw error; } finally {
    let cleanupError;
    const cleanup = async (label, action) => {
      try { await action(); }
      catch (error) {
        if (primaryError || cleanupError) report.note(`branding ${label} cleanup FAILED: ${error.message}`);
        else cleanupError = error;
      }
    };
    session.ws.off('message', network);
    await cleanup('viewport', () => clearAndSettle(session, baseline));
    await cleanup('artifact', () => fs.writeFileSync(path.join(report.dir, 'branding-observations.json'), JSON.stringify(observations, null, 2)));
    if (cleanupError) throw cleanupError;
  }
}

module.exports = { branding };

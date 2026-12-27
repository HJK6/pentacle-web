'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const L = require('../lib/design_library.cjs');
const fixture = require('./fixtures/design_library.cjs');
const { createDesignRoutes } = require('../server/designs.js');

function scratch(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'design-reader-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('a plain rollback keeps compact revision, flow and hash links readable until a component changes', async t => {
  const root = scratch(t), library = path.join(root, 'library');
  const legacy = await fixture.revision(path.join(root, 'legacy'));
  assert.equal(legacy.manifest.schema, 'design-library.v1');
  assert.equal(legacy.manifest.profile.storage, undefined);
  const plain = L.publishRevision({ dir: legacy.dir, library }).revision_id;
  const { dir, raw, component } = await fixture.compactRevision(path.join(root, 'compact'));
  const compact = L.publishRevision({ dir, library }).revision_id;
  const digest = L.sha256(raw);
  const routes = createDesignRoutes({ libraryRoot: library, watchFiles: false, pollMs: 60000 });
  const server = http.createServer((req, res) => routes.handle(req, res, req.url));
  t.after(async () => {
    await routes.close();
    await new Promise(resolve => server.close(resolve));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const fetchPath = url => fetch('http://127.0.0.1:' + server.address().port + url);
  const project = async () => (await (await fetchPath('/api/designs')).json()).projects[0];
  const selected = async () => {
    await routes.live.poll();
    await routes.live.sweep();
    await routes.live.idle();
    return project();
  };
  await routes.live.ready;
  const current = await selected();
  assert.equal(current.revision_id, compact);
  assert.equal(current.manifest.views[0].document_sha256, digest);
  const base = '/api/designs/example/';
  const urls = [base + compact + '/home', base + compact + '/media', base + 'sha256/' + digest];
  L.rollback({ library, project: 'example', revision: plain });
  assert.equal((await selected()).revision_id, plain);
  assert.equal((await fetchPath(base + plain + '/home')).status, 200);
  for (const url of urls) {
    const response = await fetchPath(url);
    assert.equal(response.status, 200);
    const value = await response.json();
    assert.deepEqual(Object.keys(value).sort(), url === urls[2] ? ['document'] : ['document', 'item']);
    assert.ok(raw.equals(Buffer.from(value.document)));
  }
  assert.equal((await fetchPath('/design-media/example/' + compact + '/' + component)).status, 404);
  const asset = path.join(library, 'projects/example/revisions', compact, component);
  const saved = fs.readFileSync(asset);
  fs.chmodSync(asset, 0o644);
  fs.writeFileSync(asset, Buffer.alloc(saved.length, 98));
  for (const url of urls) assert.equal((await fetchPath(url)).status, 404);
  fs.unlinkSync(asset);
  assert.equal((await selected()).revision_id, plain);
  assert.equal((await fetchPath(urls[2])).status, 404);
  fs.writeFileSync(asset, saved);
  await selected();
  assert.equal((await fetchPath(urls[2])).status, 200);
});

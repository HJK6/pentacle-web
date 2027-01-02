'use strict';

// Offline checks for the design comments Web gate journey and the seed it shares with the phone's simulator
// journey (test/e2e/lib/seed_design_review.py). The board step runs for real; the daemon steps run against a
// socket that answers as the daemon's wire does, so what the seed sends is checked without a daemon.

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { execFile } = require('node:child_process');
const { WebSocketServer } = require('ws');

const ROOT = path.resolve(__dirname, '..');
const SEED = path.join(ROOT, 'test/e2e/lib/seed_design_review.py');
const python = process.env.PENTACLE_PYTHON || 'python3';

function seed(...args) {
  return new Promise((resolve, reject) => execFile(python, [SEED, ...args], { cwd: ROOT, timeout: 120000 }, (error, stdout, stderr) => {
    if (error) reject(Object.assign(error, { stderr }));
    else resolve(JSON.parse(stdout.trim().split('\n').at(-1)));
  }));
}

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'design-comments-seed-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the scenario is registered once beside the other Design scenarios', () => {
  const { SCENARIOS } = require('./e2e/lib/web_scenarios');
  const names = SCENARIOS.map(([name]) => name);
  assert.equal(names.filter(name => name === 'next-design-comments').length, 1);
  assert.ok(names.indexOf('next-design-comments') > names.indexOf('next-design-review-set'));
  assert.equal(typeof SCENARIOS.find(([name]) => name === 'next-design-comments')[1], 'function');
});

test('board publishes two prototype screens with distinct recorded pictures; another tag is a newer revision', async t => {
  const dir = scratch(t);
  const library = path.join(dir, 'library');
  const one = await seed('board', '--library', library, '--staging', path.join(dir, 'staging-one'), '--tag', 'one', '--out', path.join(dir, 'one.json'));
  const two = await seed('board', '--library', library, '--staging', path.join(dir, 'staging-two'), '--tag', 'two');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'one.json'), 'utf8')), one);
  assert.equal(one.project_id, 'review-comments');
  assert.equal(one.design_id, 'review-board');
  assert.match(one.revision_id, /^[0-9a-f]{64}$/);
  assert.notEqual(one.revision_id, two.revision_id);
  assert.deepEqual(one.screens.map(screen => [screen.view_id, screen.title, screen.w, screen.h]), [['overview', 'Overview', 1440, 900], ['detail', 'Project detail', 1440, 900]]);
  const pictures = [...one.screens, ...two.screens].map(screen => fs.readFileSync(screen.picture));
  for (const picture of pictures) assert.equal(picture.subarray(1, 4).toString(), 'PNG');
  assert.equal(new Set(pictures.map(picture => picture.toString('hex'))).size, 4, 'every screen of every revision has its own picture');
  const manifest = JSON.parse(fs.readFileSync(path.join(library, 'projects', 'review-comments', 'revisions', one.revision_id, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.views.map(view => [view.id, view.variant]), [['overview', 'prototype'], ['detail', 'prototype']]);
});

// A socket that answers as the daemon does: welcome first, then one reply per command.
async function fakeDaemon(t, answer) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise(resolve => server.once('listening', resolve));
  const seen = [];
  const nonce = crypto.randomBytes(32).toString('base64url');
  server.on('connection', socket => {
    const connection = { hello: null };
    socket.send(JSON.stringify({ type: 'welcome', auth: { operator: { protocol_version: 2, scheme: 'hmac-sha256-v2', nonce, expires_at: Date.now() / 1000 + 10 } } }));
    socket.on('message', raw => {
      const frame = JSON.parse(raw);
      if (frame.type === 'hello') {
        connection.hello = frame;
        socket.send(JSON.stringify({ type: 'snapshot', sessions: [] }));
        return;
      }
      seen.push({ hello: connection.hello, frame });
      socket.send(JSON.stringify({ request_id: frame.request_id, ...answer(frame, connection.hello) }));
    });
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { port: String(server.address().port), seen, nonce };
}

test('ask writes the pictures to the blob store and asks as the seat; list reads as the seat; comment proves an operator', async t => {
  const dir = scratch(t);
  const board = await seed('board', '--library', path.join(dir, 'library'), '--staging', path.join(dir, 'staging'), '--out', path.join(dir, 'board.json'));
  const token = path.join(dir, 'producer.token');
  fs.writeFileSync(token, 'f'.repeat(64), { mode: 0o600 });
  const qid = 'next_lanes__seed-check';
  const proof = { schema_version: 1, question_id: qid, revision_id: board.revision_id, open: true };
  const daemon = await fakeDaemon(t, frame => {
    if (frame.type === 'prompt.ask') return { type: 'prompt.ask.ok', comments_asset_id: 'design-review-' + qid };
    if (frame.type === 'asset.comments.list') return { type: 'asset.comments.list.ok', design_review: proof, comments: [] };
    if (frame.type === 'asset.comment.add') return { type: 'asset.comment.add.ok', comment: { comment_id: 'c1', block_id: frame.block_id } };
    return { type: 'fixture.error', error_code: 'unexpected' };
  });
  const blobs = path.join(dir, 'blobs');
  const review = await seed('ask', '--port', daemon.port, '--producer', 'local:web-gate-1', '--token-file', token, '--blob-root', blobs,
    '--board', path.join(dir, 'board.json'), '--question-id', qid, '--out', path.join(dir, 'review.json'));
  assert.equal(review.asset_id, 'design-review-' + qid);
  assert.deepEqual(review.proof, proof);
  const [asked, listed] = daemon.seen;
  assert.equal(asked.hello.from_stream_id, 'local:web-gate-1');
  assert.equal(asked.hello.stream_token, 'f'.repeat(64));
  assert.equal(asked.frame.from_stream_id, 'local:web-gate-1', 'prompt.ask names the producer stream itself');
  const { envelope } = asked.frame;
  assert.equal(envelope.question_id, qid);
  assert.equal(envelope.producer_stream_id, 'local:web-gate-1');
  assert.equal(envelope.card.kind, 'review');
  assert.equal(envelope.card.design.revision_id, board.revision_id);
  for (const [index, screen] of envelope.card.design.screens.entries()) {
    const stored = fs.readFileSync(path.join(blobs, screen.blob.sha.slice(0, 2), screen.blob.sha));
    assert.equal(crypto.createHash('sha256').update(stored).digest('hex'), screen.blob.sha);
    assert.deepEqual(stored, fs.readFileSync(board.screens[index].picture), 'the card shows the recorded picture');
    assert.equal(screen.blob.bytes, stored.length);
  }
  assert.equal(listed.frame.type, 'asset.comments.list');
  assert.equal(listed.frame.asset_id, review.asset_id);

  // The second client: a fresh operator credential in the registry, and each kind of comment.
  const registryDir = path.join(dir, 'operator-auth');
  fs.mkdirSync(registryDir, { mode: 0o700 });
  const operatorFile = path.join(dir, 'operator.token');
  const issued = await seed('operator', '--registry', path.join(registryDir, 'registry.json'), '--out', operatorFile);
  assert.equal(issued.client_kind, 'pentacle-mobile');
  assert.equal(fs.statSync(operatorFile).mode & 0o777, 0o600);
  assert.equal(JSON.stringify(issued).includes(fs.readFileSync(operatorFile, 'utf8')), false, 'the envelope is never printed');
  const reviewFile = path.join(dir, 'review.json');
  await seed('comment', '--port', daemon.port, '--operator-token-file', operatorFile, '--review', reviewFile, '--view', 'detail', '--x', '0.25', '--y', '0.75', '--body', 'A pin', '--client-ref', 'ref-1');
  await seed('comment', '--port', daemon.port, '--operator-token-file', operatorFile, '--review', reviewFile, '--pin', '1', '--body', 'More');
  await seed('comment', '--port', daemon.port, '--operator-token-file', operatorFile, '--review', reviewFile, '--whole', '--body', 'All of it');
  await seed('list', '--port', daemon.port, '--review', reviewFile, '--token-file', token);
  const adds = daemon.seen.slice(2, 5);
  const fields = ({ frame }) => Object.fromEntries(Object.entries(frame).filter(([key]) => !['type', 'request_id', 'asset_id'].includes(key)));
  assert.deepEqual(adds.map(fields), [
    { block_id: 'new', anchor: { v: 1, view_id: 'detail', x: 0.25, y: 0.75 }, body: 'A pin', client_ref: 'ref-1' },
    { block_id: 'pin-1', body: 'More' },
    { section_id: 'design', block_id: 'whole', body: 'All of it' },
  ]);
  const envelopeText = fs.readFileSync(operatorFile, 'utf8');
  const record = JSON.parse(Buffer.from(envelopeText.slice('pentacle-auth-v2:'.length), 'base64url'));
  for (const { hello } of adds) {
    assert.equal(hello.client, 'pentacle-mobile');
    assert.equal(hello.from_stream_id, undefined, 'the operator connection is not a seat');
    assert.equal(hello.auth_v2.credential_id, record.credential_id);
    const transcript = `pentacle-operator-v2\0chat-streamd\0${daemon.nonce}\0${record.credential_id}\0pentacle-mobile`;
    assert.equal(hello.auth_v2.proof, crypto.createHmac('sha256', Buffer.from(record.proof_key, 'base64url')).update(transcript).digest('base64url'));
  }
  const read = daemon.seen.at(-1);
  assert.equal(read.hello.from_stream_id, 'local:web-gate-1');
  assert.equal(read.frame.type, 'asset.comments.list');
});

test('a refusal stops the seed with its code and nothing printed as success', async t => {
  const dir = scratch(t);
  const board = path.join(dir, 'board.json');
  await seed('board', '--library', path.join(dir, 'library'), '--staging', path.join(dir, 'staging'), '--out', board);
  fs.writeFileSync(path.join(dir, 'producer.token'), 'e'.repeat(64));
  const daemon = await fakeDaemon(t, () => ({ type: 'prompt.error', error_code: 'stream_ownership_unverified' }));
  await assert.rejects(seed('ask', '--port', daemon.port, '--producer', 'local:web-gate-1', '--token-file', path.join(dir, 'producer.token'),
    '--blob-root', path.join(dir, 'blobs'), '--board', board), error => /stream_ownership_unverified/.test(error.stderr));
});

test('answer reads the recorded answer read only: feedback with no selection, an approval, an open question, an unknown one', async t => {
  const dir = scratch(t);
  const db = path.join(dir, 'notifications.db');
  // The daemon's own schema, then made-up rows as the store keeps them.
  await new Promise((resolve, reject) => execFile(python, ['-c', `
import json, sqlite3, sys
sys.path[:0] = ['services']
from _shared.notifications_store import NotificationStore
NotificationStore(sys.argv[1])
rows = [("q-feedback", "answered", {"custom_text": "2 comments", "action_kind": "resolved"}),
        ("q-approved", "answered", {"selections": ["approve"], "action_kind": "yes_no"}),
        ("q-open", "open", None)]
with sqlite3.connect(sys.argv[1]) as conn:
    for qid, state, answer in rows:
        conn.execute("INSERT INTO agent_questions (question_id, schema_version, state, envelope, answer) VALUES (?,1,?,'{}',?)",
                     (qid, state, json.dumps(answer) if answer else None))
`, db], { cwd: ROOT }, error => error ? reject(error) : resolve()));
  const before = fs.readFileSync(db);
  assert.deepEqual(await seed('answer', '--notifications-db', db, 'q-feedback'),
    { question_id: 'q-feedback', state: 'answered', selections: [], custom_text: '2 comments' });
  assert.deepEqual(await seed('answer', '--notifications-db', db, 'q-approved'),
    { question_id: 'q-approved', state: 'answered', selections: ['approve'], custom_text: null });
  assert.deepEqual(await seed('answer', '--notifications-db', db, 'q-open'),
    { question_id: 'q-open', state: 'open', selections: [], custom_text: null });
  await assert.rejects(seed('answer', '--notifications-db', db, 'q-none'), error => /no question q-none/.test(error.stderr));
  assert.deepEqual(fs.readFileSync(db), before, 'nothing is written');
});

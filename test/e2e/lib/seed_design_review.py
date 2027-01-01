#!/usr/bin/env python3
"""Seed one open two-screen design review on a running loopback fixture daemon.

The seed for both the Web gate and the phone simulator journey of design review comments
(spec_pentacle__design_review_anchored_comments_2026_12). Everything goes through the
candidate's own paths: the board is published with the Design library's code, the pictures
are written to the daemon's blob store, the review is asked with `prompt.ask` as a seat (so
the daemon creates the comment binding itself), and a comment is added over a second real
operator connection.

Steps, against a daemon started as test/e2e/web_gate.js starts it (web_gate_daemon.py with
`--blob-root <scratch>/blobs`, its registry at `<scratch>/operator-auth/registry.json`, and a
seat token granted by seed_web_gate.py `--token-file`):

    seed_design_review.py board --library <web host design library> --staging <dir> --out board.json
    seed_design_review.py ask --port <daemon port> --producer local:web-gate-1 \
        --token-file <scratch>/web-gate-1.token --blob-root <scratch>/blobs --board board.json --out review.json
    seed_design_review.py operator --registry <scratch>/operator-auth/registry.json --out <dir>/operator.token
    seed_design_review.py comment --port <daemon port> --operator-token-file <dir>/operator.token \
        --review review.json --view overview --x 0.3 --y 0.4 --body "A pin from the second client"
    seed_design_review.py list --port <daemon port> --review review.json --token-file <scratch>/web-gate-1.token
    seed_design_review.py answer --notifications-db <scratch>/notifications.db <question id>

`board --tag <word>` publishes a newer revision of the same board, for a second review.

`answer` reads the answer the daemon recorded for a question straight from its store, read only, and prints
`{"question_id", "state", "selections", "custom_text"}`: the state as stored (`open` until the answer is
recorded), the selected option values (empty for feedback) and the answer's text (`<n> comments` for Send
feedback n). It is the phone scenario's `design_answer_readback_command`; an unknown question exits non-zero.

Each step prints one JSON line (and writes it to `--out` when given). Data is synthetic.
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[3]
sys.path[:0] = [str(ROOT / "services"), str(ROOT / "services" / "chat-stream-v2")]

PROJECT, DESIGN = "review-comments", "review-board"
SCREENS = [("overview", "Overview"), ("detail", "Project detail")]
W, H = 1440, 900

# The board, staged and published by the Design library's own code (as stageReviewsBoard
# does in next_design_scenarios.cjs); each screen's recorded picture is a distinct PNG.
BOARD_JS = r"""
const fs = require('node:fs'), path = require('node:path');
const [root, staging, library, project, design, screens, tag] = process.argv.slice(1);
const { revision } = require(path.join(root, 'test/fixtures/design_library.cjs'));
const { publishRevision, inventory } = require(path.join(root, 'lib/design_library.cjs'));
const views = JSON.parse(screens);
(async () => {
  const staged = await revision(staging, {
    id: project, stills: view => 'design-review-seed:' + tag + ':' + view.id,
    configure(drop, payload) {
      const first = drop.views[0];
      // A made-up weekly page, so that a picture of the journey shows what a comment is about.
      const bars = { overview: [5, 7, 4, 8, 6], detail: [3, 2, 6, 4, 7] };
      const page = (id, title) => `<!doctype html><html><body style="margin:0;padding:56px 72px;font:22px system-ui;background:#f6f7f9;color:#1c2330"><h1 style="margin:0;font-size:44px">${title}</h1><p style="color:#68707f">This week · ${tag}</p>`
        + '<div style="display:flex;align-items:flex-end;gap:36px;height:440px;padding:32px;margin-top:36px;background:#fff;border-radius:20px">'
        + ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((day, i) => `<div style="flex:1;text-align:center"><div style="height:${(bars[id] || bars.overview)[i] * 42}px;background:#4b7bec;border-radius:12px 12px 0 0"></div><p>${day}</p></div>`).join('') + '</div></body></html>';
      for (const [id, title] of views) fs.writeFileSync(path.join(payload, id + '.html'), page(id, title));
      drop.title = 'Review comments';
      drop.files = inventory(payload);
      // Prototypes, so Preview is the interactive design and Comment its recorded picture.
      drop.views = views.map(([id, title]) => ({ ...first, id, title, entry: id + '.html', variant: 'prototype', viewport: { width: %(w)d, height: %(h)d } }));
      drop.designs = [{ id: design, title: 'Review board', nodes: views.map(([view], i) => ({ type: 'screen', view, x: i * 1600, y: 0 })) }];
    },
  });
  publishRevision({ dir: staged.dir, library });
  const byId = new Map(staged.manifest.views.map(view => [view.id, view]));
  console.log(JSON.stringify({ project_id: project, design_id: design, revision_id: staged.manifest.revision_id,
    screens: views.map(([id, title]) => ({ view_id: id, title, w: %(w)d, h: %(h)d, picture: path.join(staged.dir, byId.get(id).screenshots[0].path) })) }));
})().catch(error => { console.error(error); process.exit(1); });
""" % {"w": W, "h": H}


def emit(result: dict, out: str | None) -> dict:
    line = json.dumps(result, sort_keys=True)
    if out:
        Path(out).write_text(line + "\n")
    print(line)
    return result


def board(args) -> dict:
    made = subprocess.run(["node", "-e", BOARD_JS, str(ROOT), args.staging, args.library, args.project, args.design,
                           json.dumps(SCREENS), args.tag], cwd=ROOT, capture_output=True, text=True, timeout=120)
    if made.returncode:
        raise SystemExit(f"board not published: {made.stderr[-2000:]}")
    return json.loads(made.stdout.strip().splitlines()[-1])


async def _request(port: int, hello: dict | None, message: dict, *, operator_envelope: str | None = None) -> dict:
    """One command on its own connection, as a seat (`hello`) or as an operator (auth v2)."""
    from websockets.asyncio.client import connect
    async with asyncio.timeout(20), connect(f"ws://127.0.0.1:{port}", max_size=None) as client:
        if operator_envelope:
            from _shared import operator_auth
            identity = operator_auth.decode_envelope(operator_envelope)
            welcome = json.loads(await client.recv())
            nonce = welcome["auth"]["operator"]["nonce"]
            hello = {"type": "hello", "client": identity["client_kind"], "subscribe": {"mode": "rpc", "snapshot": False},
                     "auth_v2": {"scheme": operator_auth.AUTH_SCHEME, "credential_id": identity["credential_id"],
                                 "proof": operator_auth.make_proof(identity["proof_key"], nonce, identity["credential_id"],
                                                                   identity["client_kind"])}}
        await client.send(json.dumps(hello))
        if hello.get("from_stream_id"):
            # A seat's command names its own stream, as `prompt.ask` requires.
            message = {**message, "from_stream_id": hello["from_stream_id"]}
        sent = False
        while True:
            frame = json.loads(await client.recv())
            if frame.get("type") in ("auth.error", "hello.error"):
                raise SystemExit(f"connection refused: {frame.get('error_code') or frame.get('error')}")
            if not sent and frame.get("type") in ("snapshot", "ready", "hello"):
                await client.send(json.dumps(message))
                sent = True
            elif sent and frame.get("request_id") == message["request_id"]:
                return frame


def ask(args) -> dict:
    spec = json.loads(Path(args.board).read_text())
    token = Path(args.token_file).read_text().strip()
    screens = []
    for screen in spec["screens"]:
        body = Path(screen["picture"]).read_bytes()
        sha = hashlib.sha256(body).hexdigest()
        target = Path(args.blob_root) / sha[:2] / sha
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(body)
        screens.append({"view_id": screen["view_id"], "title": screen["title"], "w": screen["w"], "h": screen["h"],
                        "blob": {"sha": sha, "mime": "image/png", "bytes": len(body)}})
    qid = args.question_id
    options = [{"label": f"Approve all {len(screens)} screens", "value": "approve"}]
    envelope = {
        "schema_version": 1, "question_id": qid, "dedup_key": qid, "producer_stream_id": args.producer,
        "title": "Review the comments board", "body": "Approve these screens or say what to change.",
        "response_mode": "single_choice", "allow_custom": True, "options": options,
        "card": {"v": 1, "kind": "review", "design": {"project_id": spec["project_id"], "design_id": spec["design_id"],
                                                      "revision_id": spec["revision_id"], "label": "revision 1",
                                                      "screens": screens}},
    }
    actions = [{"kind": "yes_no", "action_id": "design-review-seed-approve", "label": options[0]["label"], "choice": True,
                "value": {"schema_version": 1, "question_id": qid, "answer": "approve"}}]
    seat = {"type": "hello", "client": "test", "from_stream_id": args.producer, "stream_token": token,
            "subscribe": {"all": True}}
    asked = asyncio.run(_request(args.port, seat, {"type": "prompt.ask", "request_id": "seed-ask", "envelope": envelope,
                                                   "actions": actions}))
    if asked.get("type") != "prompt.ask.ok" or not asked.get("comments_asset_id"):
        raise SystemExit(f"review not asked with a comment store: {asked.get('type')} {asked.get('error_code')}")
    listed = asyncio.run(_request(args.port, seat, {"type": "asset.comments.list", "request_id": "seed-list",
                                                    "asset_id": asked["comments_asset_id"]}))
    proof = listed.get("design_review") or {}
    if listed.get("type") != "asset.comments.list.ok" or proof.get("question_id") != qid or proof.get("open") is not True:
        raise SystemExit(f"binding not proven: {listed.get('type')} {listed.get('error_code')}")
    return {"question_id": qid, "asset_id": asked["comments_asset_id"], "producer_stream_id": args.producer,
            "project_id": spec["project_id"], "design_id": spec["design_id"], "revision_id": spec["revision_id"],
            "screens": screens, "proof": proof}


def operator(args) -> dict:
    from _shared import operator_auth
    registry = operator_auth.OperatorCredentialRegistry(Path(args.registry))
    credential_id, envelope = registry.issue(args.kind, label="design review seed")
    descriptor = os.open(args.out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w") as token:
        token.write(envelope)
    # The envelope stays in the file; only its id is printed.
    return {"credential_id": credential_id, "client_kind": args.kind, "token_file": args.out}


def comment(args) -> dict:
    review = json.loads(Path(args.review).read_text())
    message = {"type": "asset.comment.add", "request_id": "seed-comment", "asset_id": review["asset_id"], "body": args.body}
    if args.whole:
        message.update(section_id="design", block_id="whole")
    elif args.pin:
        message["block_id"] = f"pin-{args.pin}"
    else:
        message.update(block_id="new", anchor={"v": 1, "view_id": args.view, "x": args.x, "y": args.y})
    if args.client_ref:
        message["client_ref"] = args.client_ref
    envelope = Path(args.operator_token_file).read_text().strip()
    reply = asyncio.run(_request(args.port, None, message, operator_envelope=envelope))
    if reply.get("type") != "asset.comment.add.ok":
        raise SystemExit(f"comment refused: {reply.get('error_code') or reply.get('error')}")
    return reply["comment"]


def listed(args) -> dict:
    """The comments as the asking seat reads them, with the proof object."""
    review = json.loads(Path(args.review).read_text())
    seat = {"type": "hello", "client": "test", "from_stream_id": review["producer_stream_id"],
            "stream_token": Path(args.token_file).read_text().strip(), "subscribe": {"all": True}}
    reply = asyncio.run(_request(args.port, seat, {"type": "asset.comments.list", "request_id": "seed-read",
                                                   "asset_id": review["asset_id"]}))
    if reply.get("type") != "asset.comments.list.ok":
        raise SystemExit(f"comments not listed: {reply.get('error_code') or reply.get('error')}")
    return {"design_review": reply.get("design_review"), "comments": reply["comments"]}


def answered(args) -> dict:
    """The answer as the daemon stored it, read only: the store's own rule for the selections."""
    import sqlite3
    from _shared.notifications_store import _derive_agent_question_selections

    path = Path(args.notifications_db).resolve()
    with sqlite3.connect(f"file:{path}?mode=ro", uri=True) as conn:
        row = conn.execute("SELECT state, answer FROM agent_questions WHERE question_id=?", (args.question_id,)).fetchone()
    if row is None:
        raise SystemExit(f"no question {args.question_id}")
    answer = json.loads(row[1]) if row[1] else {}
    return {"question_id": args.question_id, "state": row[0],
            "selections": (_derive_agent_question_selections(answer) or []) if answer else [],
            "custom_text": answer.get("custom_text")}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    steps = parser.add_subparsers(dest="step", required=True)
    one = steps.add_parser("board")
    one.add_argument("--library", required=True)
    one.add_argument("--staging", required=True)
    one.add_argument("--project", default=PROJECT)
    one.add_argument("--design", default=DESIGN)
    one.add_argument("--tag", default="one", help="a new tag publishes a newer revision of the same board")
    one.add_argument("--out")
    two = steps.add_parser("ask")
    two.add_argument("--port", type=int, required=True)
    two.add_argument("--producer", required=True)
    two.add_argument("--token-file", required=True)
    two.add_argument("--blob-root", required=True)
    two.add_argument("--board", required=True)
    two.add_argument("--question-id", default="q-design-review-seed")
    two.add_argument("--out")
    three = steps.add_parser("operator")
    three.add_argument("--registry", required=True)
    three.add_argument("--out", required=True)
    three.add_argument("--kind", default="pentacle-mobile", choices=["pentacle", "pentacle-mobile"])
    four = steps.add_parser("comment")
    four.add_argument("--port", type=int, required=True)
    four.add_argument("--operator-token-file", required=True)
    four.add_argument("--review", required=True)
    four.add_argument("--body", required=True)
    where = four.add_mutually_exclusive_group()
    where.add_argument("--whole", action="store_true")
    where.add_argument("--pin", type=int)
    four.add_argument("--view", default=SCREENS[0][0])
    four.add_argument("--x", type=float, default=0.5)
    four.add_argument("--y", type=float, default=0.5)
    four.add_argument("--client-ref")
    four.add_argument("--out")
    five = steps.add_parser("list")
    five.add_argument("--port", type=int, required=True)
    five.add_argument("--review", required=True)
    five.add_argument("--token-file", required=True)
    five.add_argument("--out")
    six = steps.add_parser("answer")
    six.add_argument("--notifications-db", required=True)
    six.add_argument("question_id")
    six.add_argument("--out")
    args = parser.parse_args()
    run = {"board": board, "ask": ask, "operator": operator, "comment": comment, "list": listed,
           "answer": answered}[args.step]
    emit(run(args), getattr(args, "out", None) if args.step != "operator" else None)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

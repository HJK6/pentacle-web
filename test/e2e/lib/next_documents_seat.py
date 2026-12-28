#!/usr/bin/env python3
"""Receiving seat for the next-documents web gate scenario.

Usage: next_documents_seat.py <seat-dir> <native-session-id>

Runs only inside the scenario's private tmux pane. It is the provider boundary
and nothing else: it records every byte the pane delivers to
<seat-dir>/received.bin, and for each submission (Enter outside a bracketed
paste) it appends the text to <seat-dir>/submissions.jsonl and one native-format
Claude user record to <seat-dir>/transcript.jsonl, which the fixture daemon's
own ingest reads. It writes no reply, receipt or daemon state: whether the turn
landed is decided by the daemon from that ingest alone.
"""
from __future__ import annotations

import datetime
import json
import os
from pathlib import Path
import sys
import termios
import tty
import uuid

PASTE_START = b"\x1b[200~"
PASTE_END = b"\x1b[201~"
ENTER = 0x0D  # tmux send-keys Enter in a raw-mode pane


def split_submission(pending: bytes) -> tuple[bytes | None, bytes]:
    """(text, rest) for the first Enter outside a bracketed paste, else (None, pending).

    The paste markers are dropped from the text; every other byte is kept.
    """
    body = bytearray()
    in_paste = False
    index = 0
    while index < len(pending):
        if pending.startswith(PASTE_START, index):
            in_paste, index = True, index + len(PASTE_START)
            continue
        if pending.startswith(PASTE_END, index):
            in_paste, index = False, index + len(PASTE_END)
            continue
        byte = pending[index]
        if byte == ENTER and not in_paste:
            return bytes(body), pending[index + 1:]
        body.append(byte)
        index += 1
    return None, pending


def append(path: Path, data: bytes) -> None:
    with path.open("ab") as target:
        target.write(data)
        target.flush()
        os.fsync(target.fileno())


def main() -> int:
    seat, session_id = Path(sys.argv[1]).resolve(), sys.argv[2]
    stdin = sys.stdin.fileno()
    saved = termios.tcgetattr(stdin)
    # Raw mode: no line-length limit, no echo, no newline translation.
    tty.setraw(stdin)
    try:
        # Ask for bracketed paste, as provider TUIs do, so tmux frames the paste.
        os.write(1, b"\x1b[?2004hREADY\r\n> ")
        pending = b""
        count = 0
        while True:
            chunk = os.read(stdin, 65536)
            if not chunk:
                return 0
            append(seat / "received.bin", chunk)
            pending += chunk
            while True:
                text, pending = split_submission(pending)
                if text is None:
                    break
                if not text:
                    continue
                count += 1
                record_id = str(uuid.uuid4())
                try:
                    decoded = text.decode("utf-8")
                except UnicodeDecodeError:
                    append(seat / "submissions.jsonl", (json.dumps(
                        {"index": count, "error": "not utf-8", "hex": text.hex()}) + "\n").encode())
                    continue
                append(seat / "submissions.jsonl", (json.dumps(
                    {"index": count, "uuid": record_id, "text": decoded}) + "\n").encode())
                record = {
                    "type": "user", "sessionId": session_id, "uuid": record_id,
                    "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                    "message": {"role": "user", "content": decoded},
                }
                append(seat / "transcript.jsonl", (json.dumps(record) + "\n").encode())
                os.write(1, f"received {count}\r\n> ".encode())
    finally:
        termios.tcsetattr(stdin, termios.TCSADRAIN, saved)


if __name__ == "__main__":
    raise SystemExit(main())

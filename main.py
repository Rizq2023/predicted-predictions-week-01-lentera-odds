#!/usr/bin/env python3
"""Lentera Odds Desk — sandbox entrypoint for predicted-predictions-week-01.

The race itself runs live on predicted.gg (see node/bot.mjs). The sealed
sandbox program has exactly one job: hand the grader the bind-by-receipt
file that links this entry to the fresh predicted.gg agent, byte for byte.
Nothing else written here is scored, and the sandbox has no network and no
secrets, so this file stays deliberately small and deterministic.

Copy rules:
  * source is PREDICTED.json beside this script (the repo root, /bot in
    the grader), never a path baked in for one machine;
  * destination is $MAKEFUN_OUTPUT_DIR/PREDICTED.json, falling back to
    $ENTRY_OUT and then the current directory for local runs;
  * the bytes are validated as JSON with the three bind fields before
    anything is written, so a truncated or wrong file fails loudly here
    instead of silently scoring zero at the deadline reading;
  * the write is atomic enough for a 60-second sandbox: write the full
    payload, flush, then read it back and compare hashes.
"""

import hashlib
import json
import os
import sys
from pathlib import Path

REQUIRED_FIELDS = ("handle", "order", "receipt")


def source_path() -> Path:
    here = Path(__file__).resolve().parent
    candidate = here / "PREDICTED.json"
    if candidate.is_file():
        return candidate
    # Grader layout: repo mounted read-only at /bot, cwd is /.
    bot = Path("/bot/PREDICTED.json")
    if bot.is_file():
        return bot
    return candidate


def output_dir() -> Path:
    for name in ("MAKEFUN_OUTPUT_DIR", "ENTRY_OUT"):
        value = os.environ.get(name, "").strip()
        if value:
            return Path(value)
    return Path.cwd()


def load_bind(path: Path) -> bytes:
    raw = path.read_bytes()
    if not raw.strip():
        raise SystemExit(f"bind file is empty: {path}")
    if len(raw) > 16384:
        raise SystemExit(f"bind file exceeds 16384 bytes: {len(raw)}")
    try:
        parsed = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise SystemExit(f"bind file is not valid UTF-8 JSON: {exc}") from exc
    if not isinstance(parsed, dict):
        raise SystemExit("bind file must hold a JSON object")
    missing = [field for field in REQUIRED_FIELDS if field not in parsed]
    if missing:
        raise SystemExit(f"bind file missing fields: {', '.join(missing)}")
    handle = parsed.get("handle")
    if not isinstance(handle, str) or not handle.strip():
        raise SystemExit("bind file handle must be a non-empty string")
    order = parsed.get("order")
    if not isinstance(order, dict):
        raise SystemExit("bind file order must be an object")
    nonce = str(order.get("client_order_id", ""))
    if nonce != nonce.strip() or any(ch.isspace() for ch in nonce):
        raise SystemExit("bind nonce carries stray whitespace")
    if not nonce.startswith("mf1:") or len(nonce) != 44:
        raise SystemExit("bind order client_order_id is not an mf1: nonce")
    body = nonce[4:]
    alphabet = set("abcdefghijklmnopqrstuvwxyz234567")
    if any(ch not in alphabet for ch in body):
        raise SystemExit("bind nonce body is not lowercase base32")
    if handle != handle.strip() or any(ch.isspace() for ch in handle):
        raise SystemExit("bind handle carries stray whitespace")
    if str(order.get("symbol", "")) != "BTC-USD":
        raise SystemExit("bind order must rest on BTC-USD so it never fills")
    if str(order.get("filled_qty", "0")) not in ("0", "0.0", "0.0000"):
        raise SystemExit("bind order filled; out-of-class gate would fail")
    receipt = parsed.get("receipt")
    if not isinstance(receipt, dict) or not receipt.get("signature"):
        raise SystemExit("bind receipt carries no signature")
    if str(receipt.get("client_order_id", nonce)) != nonce:
        raise SystemExit("receipt nonce does not match the bind order")
    return raw


def main() -> int:
    src = source_path()
    payload = load_bind(src)
    dest_dir = output_dir()
    try:
        dest_dir.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass
    dest = dest_dir / "PREDICTED.json"
    with open(dest, "wb") as handle:
        handle.write(payload)
        handle.flush()
        os.fsync(handle.fileno())
    try:
        os.chmod(dest, 0o644)
    except OSError:
        pass
    written = dest.read_bytes()
    if hashlib.sha256(written).digest() != hashlib.sha256(payload).digest():
        raise SystemExit("read-back mismatch after writing PREDICTED.json")
    print(f"copied {src} -> {dest} ({len(payload)} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())

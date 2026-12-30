#!/usr/bin/env python3
"""Read-only end-to-end check of the public Bharat Log API."""

import argparse
import base64
import json
from pathlib import Path
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from server.crypto import mldsa_verify, note_body, verify_inclusion


def _get_json(base: str, path: str) -> dict:
    request = Request(f"{base.rstrip('/')}{path}", headers={"Accept": "application/json"})
    try:
        with urlopen(request, timeout=15) as response:
            return json.loads(response.read())
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError):
        raise RuntimeError(f"GET {path} failed.") from None


def smoke(base: str) -> list[str]:
    parsed = urlparse(base)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("--base must be an absolute http(s) URL.")
    checks = []

    health = _get_json(base, "/healthz")
    if health.get("ok") is not True or health.get("db") != "ok":
        raise RuntimeError("Health check did not report a ready database.")
    checks.append("healthz")

    params = _get_json(base, "/v1/params")
    if params.get("contract") != "bharatlog/v1":
        raise RuntimeError("Server contract identifier is unexpected.")
    checks.append("params")

    keys = _get_json(base, "/v1/keys")
    checkpoint = _get_json(base, "/v1/checkpoint")
    log_key = next(
        (item for item in keys["log_keys"] if item["key_id"] == checkpoint["log_key_id"]),
        None,
    )
    expected_body = note_body(
        params["origin"],
        checkpoint["tree_size"],
        bytes.fromhex(checkpoint["root_hash"]),
    )
    if log_key is None or checkpoint["note_body"] != expected_body:
        raise RuntimeError("Checkpoint note body or log key did not match.")
    if not mldsa_verify(
        base64.b64decode(log_key["public_key"], validate=True),
        expected_body.encode("utf-8"),
        base64.b64decode(checkpoint["log_sig"], validate=True),
    ):
        raise RuntimeError("Checkpoint log signature did not verify.")
    witness_keys = {item["key_id"]: item for item in keys["witness_keys"]}
    verified_witnesses = 0
    for signature in checkpoint["witnesses"]:
        witness_key = witness_keys.get(signature["key_id"])
        if witness_key and mldsa_verify(
            base64.b64decode(witness_key["public_key"], validate=True),
            expected_body.encode("utf-8"),
            base64.b64decode(signature["sig"], validate=True),
        ):
            verified_witnesses += 1
    if verified_witnesses < params["witness_threshold"]:
        raise RuntimeError("Checkpoint did not meet the witness signature threshold.")
    checks.append("checkpoint-signatures")

    first_page = _get_json(base, "/v1/entries?before=1&limit=1")
    if first_page["tree_size"] < 1 or not first_page["entries"]:
        raise RuntimeError("The log has no first entry to verify.")
    proof = _get_json(base, f"/v1/proof/0?tree_size={checkpoint['tree_size']}")
    valid = verify_inclusion(
        bytes.fromhex(proof["leaf"]),
        proof["index"],
        proof["tree_size"],
        [bytes.fromhex(item) for item in proof["path"]],
        bytes.fromhex(proof["root_hash"]),
    )
    if proof["index"] != 0 or proof["root_hash"] != checkpoint["root_hash"] or not valid:
        raise RuntimeError("Proof for the first entry did not verify against the checkpoint.")
    checks.append("first-entry-proof")
    return checks


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True, help="Base URL, for example http://localhost:8000")
    args = parser.parse_args()
    try:
        checks = smoke(args.base)
    except (RuntimeError, ValueError, KeyError, TypeError):
        print("Smoke check failed; one or more public API checks did not pass.", file=sys.stderr)
        raise SystemExit(1) from None
    for check in checks:
        print(f"PASS {check}")
    print(f"Smoke check passed ({len(checks)} checks).")

#!/usr/bin/env python3
"""Register public signing keys in log.keys without writing private keys."""

import json
import sys
from pathlib import Path

import psycopg

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from server.config import get_settings
from server.db import connect


def public_key_rows(keys: dict):
    log_key = keys.get("log")
    if not isinstance(log_key, dict):
        raise ValueError("KEYS_JSON must contain a log key")
    yield {
        "key_id": log_key["key_id"],
        "role": "log",
        "alg": log_key["alg"],
        "public_key": log_key["public_key"],
    }
    for witness in keys.get("witnesses", []):
        yield {
            "key_id": witness["key_id"],
            "role": "witness",
            "alg": witness["alg"],
            "public_key": witness["public_key"],
            "witness_id": witness["witness_id"],
        }
    for issuer in keys.get("issuers", []):
        yield {
            "key_id": issuer["key_id"],
            "role": "issuer",
            "alg": issuer["alg"],
            "public_key": json.dumps(issuer["public_jwk"], sort_keys=True, separators=(",", ":")),
            "display_name": issuer["display_name"],
            "record_type": issuer["record_type"],
        }


def initialize_registry() -> int:
    settings = get_settings()
    if not settings.keys:
        raise RuntimeError("KEYS_JSON is not configured")
    rows = list(public_key_rows(settings.keys))
    inserted = 0
    with connect(direct=True) as connection:
        for key in rows:
            connection.execute(
                """
                INSERT INTO log.keys
                    (key_id, role, alg, public_key, display_name, record_type, witness_id)
                VALUES
                    (%(key_id)s, %(role)s, %(alg)s, %(public_key)s,
                     %(display_name)s, %(record_type)s, %(witness_id)s)
                ON CONFLICT (key_id) DO NOTHING
                """,
                {
                    "display_name": None,
                    "record_type": None,
                    "witness_id": None,
                    **key,
                },
            )
            stored = connection.execute(
                "SELECT role, alg, public_key FROM log.keys WHERE key_id = %s",
                (key["key_id"],),
            ).fetchone()
            if stored is None or (
                stored["role"] != key["role"]
                or stored["alg"] != key["alg"]
                or stored["public_key"] != key["public_key"]
            ):
                raise RuntimeError(
                    f"Registered public key does not match configured key id {key['key_id']}"
                )
            inserted += 1
    return inserted


if __name__ == "__main__":
    try:
        count = initialize_registry()
    except (RuntimeError, ValueError, KeyError) as exc:
        print(f"Registry initialization failed: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc
    except psycopg.Error:
        print("Registry initialization failed: database operation did not succeed.", file=sys.stderr)
        raise SystemExit(1) from None
    print(f"Registry verified for {count} configured public keys.")

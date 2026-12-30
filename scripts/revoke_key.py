#!/usr/bin/env python3
"""Revoke a registered issuer signing key."""

import argparse
import sys
from pathlib import Path

import psycopg

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from server.db import connect


def revoke(key_id: str) -> None:
    with connect(direct=True) as connection:
        row = connection.execute(
            "SELECT role, status FROM log.keys WHERE key_id = %s FOR UPDATE",
            (key_id,),
        ).fetchone()
        if row is None:
            raise ValueError("key id is not registered")
        if row["role"] != "issuer":
            raise ValueError("only issuer keys can be revoked by this script")
        connection.execute(
            """
            UPDATE log.keys
            SET status = 'revoked', revoked_at = COALESCE(revoked_at, now())
            WHERE key_id = %s
            """,
            (key_id,),
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("key_id")
    args = parser.parse_args()
    try:
        revoke(args.key_id)
    except (RuntimeError, ValueError) as exc:
        print(f"Key revocation failed: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc
    except psycopg.Error:
        print("Key revocation failed: database operation did not succeed.", file=sys.stderr)
        raise SystemExit(1) from None
    print(f"Issuer key {args.key_id} is revoked.")

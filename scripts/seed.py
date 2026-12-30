#!/usr/bin/env python3
"""Seed a confirmed disposable, empty database with opaque benchmark leaves."""

import argparse
import base64
import os
import sys
import time
from pathlib import Path

import psycopg
from psycopg.conninfo import conninfo_to_dict

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from server.config import get_settings
from server.crypto import leaf_hash, mldsa_sign, mth, note_body
from server.db import connect
from server.record_types import RECORD_TYPES
from server.tree_store import leaves_nodes


def _arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--count", type=int, default=100000)
    parser.add_argument("--confirm-db-name", required=True)
    parser.add_argument(
        "--allow-disposable-db",
        action="store_true",
        help="explicitly confirm that this direct Postgres URL is disposable",
    )
    return parser.parse_args()


def seed(count: int, confirmed_db_name: str, allow_disposable: bool) -> int:
    settings = get_settings()
    if not settings.direct_url:
        raise RuntimeError("DIRECT_URL is required; seed will not fall back to DATABASE_URL")
    if not allow_disposable:
        raise RuntimeError("Pass --allow-disposable-db only for a throwaway database.")
    if count < 1 or count > 1_000_000:
        raise ValueError("--count must be between 1 and 1000000")
    try:
        connection_info = conninfo_to_dict(settings.direct_url)
    except psycopg.ProgrammingError:
        raise RuntimeError("DIRECT_URL is malformed.") from None
    database_name = connection_info.get("dbname")
    if not database_name or confirmed_db_name != database_name:
        raise RuntimeError("--confirm-db-name must exactly match the DIRECT_URL database name.")

    log_key = settings.keys.get("log") if settings.keys else None
    if not log_key or log_key.get("alg") != "ML-DSA-44":
        raise RuntimeError("A configured ML-DSA-44 log key is required.")
    try:
        secret_key = base64.b64decode(log_key["secret_key"], validate=True)
    except (KeyError, ValueError):
        raise RuntimeError("The configured log signing key is malformed.") from None
    issuer_key_id = RECORD_TYPES["income_certificate"]["issuer_key_id"]
    started = time.perf_counter()
    leaves = [leaf_hash(os.urandom(32)) for _ in range(count)]
    nodes = leaves_nodes(leaves)
    root = mth(leaves)
    body = note_body(settings.log_origin, count, root)
    signature = mldsa_sign(secret_key, body.encode("utf-8"))

    with connect(direct=True) as connection:
        connection.execute("SELECT pg_advisory_xact_lock(hashtext('bharatlog.log.entries'))")
        counts = connection.execute(
            """
            SELECT
                (SELECT COUNT(*) FROM log.entries) AS entries,
                (SELECT COUNT(*) FROM log.nodes) AS nodes,
                (SELECT COUNT(*) FROM log.checkpoints) AS checkpoints,
                (SELECT COUNT(*) FROM log.heads) AS heads,
                (SELECT COUNT(*) FROM issuer.records) AS records,
                (SELECT COUNT(*) FROM witness.state) AS witness_states,
                (SELECT COUNT(*) FROM log.witness_cosigs) AS cosigs,
                (SELECT COUNT(*) FROM witness.cosigs) AS witness_cosigs,
                (SELECT COUNT(*) FROM witness.evidence) AS evidence
            """
        ).fetchone()
        if any(counts[key] for key in counts):
            raise RuntimeError("Seed target is not empty; refusing to append benchmark data.")
        registered = connection.execute(
            "SELECT 1 FROM log.keys WHERE key_id = %s AND role = 'issuer'",
            (issuer_key_id,),
        ).fetchone()
        registered_log = connection.execute(
            "SELECT 1 FROM log.keys WHERE key_id = %s AND role = 'log'",
            (log_key["key_id"],),
        ).fetchone()
        if registered is None or registered_log is None:
            raise RuntimeError("Public log and issuer keys must be registered before seeding.")

        with connection.cursor() as cursor:
            with cursor.copy(
                """
                COPY log.entries (idx, leaf_hash, record_type, issuer_key_id, kind, prev_index)
                FROM STDIN
                """
            ) as copier:
                for index, leaf in enumerate(leaves):
                    copier.write_row(
                        (index, leaf, "income_certificate", issuer_key_id, "issue", None)
                    )
            with cursor.copy("COPY log.nodes (level, pos, hash) FROM STDIN") as copier:
                for (level, position), node in nodes.items():
                    copier.write_row((level, position, node))
        connection.execute(
            """
            INSERT INTO log.checkpoints
                (tree_size, root_hash, note_body, log_key_id, log_sig, log_signed_at)
            VALUES (%s, %s, %s, %s, %s, now())
            """,
            (count, root, body, log_key["key_id"], signature),
        )

    from server.witnesses import tick_witness

    for witness in settings.keys.get("witnesses", []):
        result = tick_witness(witness["witness_id"], direct=True)
        if result["action"] not in ("cosigned", "noop"):
            raise RuntimeError(f"Witness {witness['witness_id']} refused the seeded checkpoint.")
    elapsed = time.perf_counter() - started
    print(f"Seeded {count:,} synthetic hash-only entries in {elapsed:.2f}s ({count / elapsed:,.0f} entries/s).")
    print(f"Checkpoint size: {count:,}; root: {root.hex()}")
    return count


if __name__ == "__main__":
    args = _arguments()
    try:
        seed(args.count, args.confirm_db_name, args.allow_disposable_db)
    except (RuntimeError, ValueError, KeyError) as exc:
        print(f"Seed failed: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc
    except psycopg.Error:
        print("Seed failed: a database operation did not succeed.", file=sys.stderr)
        raise SystemExit(1) from None

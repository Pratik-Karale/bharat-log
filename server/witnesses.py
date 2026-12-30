"""Witness checkpoint validation, cosigning, and permanent refusal evidence."""

import base64
import logging
from datetime import datetime, timezone

import psycopg
from fastapi import APIRouter, HTTPException
from psycopg.types.json import Jsonb

from . import db, tree_store
from .config import get_settings
from .crypto import mldsa_sign, mldsa_verify, note_body, verify_consistency
from .public_api import _checkpoint, _time

router = APIRouter()
logger = logging.getLogger(__name__)


def _witness_config(witness_id: str) -> dict:
    settings = get_settings()
    witnesses = settings.keys.get("witnesses", []) if settings.keys else []
    match = next((item for item in witnesses if item.get("witness_id") == witness_id), None)
    if match is None:
        raise HTTPException(
            status_code=404,
            detail={"code": "UNKNOWN_WITNESS", "message": "Witness id is not configured."},
        )
    return match


def _refusal_message(reason: str, presented: dict, state: dict | None) -> str:
    size = presented["tree_size"]
    previous_size = state["last_tree_size"] if state else None
    if reason == "root_mismatch_same_size":
        return (
            f"Presented checkpoint at size {size} has root {presented['root_hash'].hex()}, "
            f"but this witness already cosigned root {bytes(state['last_root']).hex()} at size {size}."
        )
    if reason == "tree_size_regressed":
        return (
            f"Presented checkpoint has size {size}, smaller than the size "
            f"{previous_size} this witness already cosigned."
        )
    if reason == "consistency_failed":
        return (
            f"Presented checkpoint (size {size}) is not an extension of the "
            f"cosigned checkpoint (size {previous_size})."
        )
    return (
        f"Presented checkpoint at size {size} does not carry a valid log signature "
        "over its note body."
    )


def _record_refusal(connection, witness_id: str, reason: str, presented: dict,
                    state: dict | None, path: list[bytes] | None) -> int:
    previous = state or {}
    existing = connection.execute(
        """
        SELECT evidence_id FROM witness.evidence
        WHERE witness_id = %s AND reason = %s
          AND presented_tree_size = %s AND presented_root = %s
          AND prev_tree_size IS NOT DISTINCT FROM %s
          AND prev_root IS NOT DISTINCT FROM %s
        ORDER BY evidence_id DESC LIMIT 1
        """,
        (
            witness_id,
            reason,
            presented["tree_size"],
            presented["root_hash"],
            previous.get("last_tree_size"),
            previous.get("last_root"),
        ),
    ).fetchone()
    if existing is not None:
        return existing["evidence_id"]

    row = connection.execute(
        """
        INSERT INTO witness.evidence
            (witness_id, kind, reason, message, prev_tree_size, prev_root,
             prev_note_body, presented_tree_size, presented_root, presented_note_body,
             presented_log_key_id, presented_log_sig, presented_log_signed_at,
             consistency_path, detected_at)
        VALUES (%s, 'FORK', %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now())
        RETURNING evidence_id
        """,
        (
            witness_id,
            reason,
            _refusal_message(reason, presented, state),
            previous.get("last_tree_size"),
            previous.get("last_root"),
            previous.get("last_note_body"),
            presented["tree_size"],
            presented["root_hash"],
            presented["note_body"],
            presented["log_key_id"],
            presented["log_sig"],
            presented["log_signed_at"],
            Jsonb([item.hex() for item in path]) if path is not None else None,
        ),
    ).fetchone()
    return row["evidence_id"]


def tick_witness(witness_id: str, *, direct: bool = False) -> dict:
    configured = _witness_config(witness_id)
    settings = get_settings()
    try:
        secret_key = base64.b64decode(configured["secret_key"], validate=True)
    except (KeyError, ValueError) as exc:
        raise RuntimeError("witness signing key is not configured correctly") from exc

    with db.connect(direct=direct) as connection:
        connection.execute(
            "SELECT pg_advisory_xact_lock(hashtext(%s))",
            (f"bharatlog.witness.{witness_id}",),
        )
        checkpoint = connection.execute(
            "SELECT * FROM log.checkpoints ORDER BY tree_size DESC LIMIT 1"
        ).fetchone()
        if checkpoint is None:
            return {
                "witness_id": witness_id,
                "action": "noop",
                "tree_size": 0,
                "root_hash": None,
                "evidence_id": None,
            }
        registered_key = connection.execute(
            """
            SELECT public_key, witness_id FROM log.keys
            WHERE key_id = %s AND role = 'witness'
            """,
            (configured["key_id"],),
        ).fetchone()
        try:
            witness_public_key = base64.b64decode(configured["public_key"], validate=True)
        except (KeyError, ValueError) as exc:
            raise RuntimeError("witness public key is not configured correctly") from exc
        if (
            registered_key is None
            or registered_key["witness_id"] != witness_id
            or base64.b64decode(registered_key["public_key"], validate=True) != witness_public_key
        ):
            raise RuntimeError("configured witness key does not match the key registry")

        presented = {
            "tree_size": checkpoint["tree_size"],
            "root_hash": bytes(checkpoint["root_hash"]),
            "note_body": checkpoint["note_body"],
            "log_key_id": checkpoint["log_key_id"],
            "log_sig": bytes(checkpoint["log_sig"]),
            "log_signed_at": checkpoint["log_signed_at"],
        }
        state = connection.execute(
            "SELECT * FROM witness.state WHERE witness_id = %s FOR UPDATE",
            (witness_id,),
        ).fetchone()

        log_key = connection.execute(
            """
            SELECT public_key, status FROM log.keys
            WHERE key_id = %s AND role = 'log'
            """,
            (presented["log_key_id"],),
        ).fetchone()
        note_is_valid = presented["note_body"] == note_body(
            settings.log_origin, presented["tree_size"], presented["root_hash"]
        )
        try:
            signature_is_valid = (
                log_key is not None
                and note_is_valid
                and mldsa_verify(
                    base64.b64decode(log_key["public_key"], validate=True),
                    presented["note_body"].encode("utf-8"),
                    presented["log_sig"],
                )
            )
        except (ValueError, TypeError):
            signature_is_valid = False

        reason = None
        path = None
        if not signature_is_valid:
            reason = "log_sig_invalid"
        elif state is None:
            pass
        elif presented["tree_size"] == state["last_tree_size"]:
            if presented["root_hash"] != bytes(state["last_root"]):
                reason = "root_mismatch_same_size"
        elif presented["tree_size"] < state["last_tree_size"]:
            reason = "tree_size_regressed"
        else:
            try:
                path = tree_store.consistency_path(
                    connection, state["last_tree_size"], presented["tree_size"]
                )
                consistent = verify_consistency(
                    state["last_tree_size"],
                    presented["tree_size"],
                    path,
                    bytes(state["last_root"]),
                    presented["root_hash"],
                )
            except (LookupError, ValueError):
                path = None
                consistent = False
            if not consistent:
                reason = "consistency_failed"

        if reason is not None:
            evidence_id = _record_refusal(
                connection, witness_id, reason, presented, state, path
            )
            return {
                "witness_id": witness_id,
                "action": "refused",
                "tree_size": presented["tree_size"],
                "root_hash": presented["root_hash"].hex(),
                "evidence_id": evidence_id,
                "reason": reason,
            }

        cosig = connection.execute(
            """
            SELECT key_id, sig, signed_at FROM witness.cosigs
            WHERE witness_id = %s AND tree_size = %s
            """,
            (witness_id, presented["tree_size"]),
        ).fetchone()
        if cosig is None:
            signed_at = datetime.now(timezone.utc)
            signature = mldsa_sign(secret_key, presented["note_body"].encode("utf-8"))
            if not mldsa_verify(
                witness_public_key, presented["note_body"].encode("utf-8"), signature
            ):
                raise RuntimeError("witness signature did not verify against its public key")
            connection.execute(
                """
                INSERT INTO witness.cosigs (witness_id, tree_size, key_id, sig, signed_at)
                VALUES (%s, %s, %s, %s, %s)
                ON CONFLICT (witness_id, tree_size) DO NOTHING
                """,
                (witness_id, presented["tree_size"], configured["key_id"], signature, signed_at),
            )
            cosig = connection.execute(
                """
                SELECT key_id, sig, signed_at FROM witness.cosigs
                WHERE witness_id = %s AND tree_size = %s
                """,
                (witness_id, presented["tree_size"]),
            ).fetchone()
        connection.execute(
            """
            INSERT INTO log.witness_cosigs (tree_size, witness_id, key_id, sig, signed_at)
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (tree_size, witness_id) DO NOTHING
            """,
            (
                presented["tree_size"],
                witness_id,
                cosig["key_id"],
                cosig["sig"],
                cosig["signed_at"],
            ),
        )
        connection.execute(
            """
            INSERT INTO witness.state
                (witness_id, key_id, last_tree_size, last_root, last_note_body, updated_at)
            VALUES (%s, %s, %s, %s, %s, now())
            ON CONFLICT (witness_id) DO UPDATE SET
                key_id = EXCLUDED.key_id,
                last_tree_size = EXCLUDED.last_tree_size,
                last_root = EXCLUDED.last_root,
                last_note_body = EXCLUDED.last_note_body,
                updated_at = now()
            """,
            (
                witness_id,
                configured["key_id"],
                presented["tree_size"],
                presented["root_hash"],
                presented["note_body"],
            ),
        )
        action = "noop" if state and state["last_tree_size"] == presented["tree_size"] else "cosigned"
        return {
            "witness_id": witness_id,
            "action": action,
            "tree_size": presented["tree_size"],
            "root_hash": presented["root_hash"].hex(),
            "evidence_id": None,
        }


@router.post("/v1/witness/{witness_id}/tick")
def post_tick(witness_id: str):
    try:
        return tick_witness(witness_id)
    except psycopg.Error:
        from .public_api import _db_error

        return _db_error()
    except RuntimeError:
        from fastapi.responses import JSONResponse

        return JSONResponse(
            status_code=500,
            content={
                "error": {
                    "code": "INTERNAL",
                    "message": "Witness could not process the checkpoint.",
                    "details": {},
                }
            },
        )


@router.get("/v1/witness/{witness_id}/latest")
def get_latest(witness_id: str):
    _witness_config(witness_id)
    try:
        with db.connect() as connection:
            state = connection.execute(
                """
                SELECT s.key_id, s.last_tree_size, c.signed_at
                FROM witness.state s
                LEFT JOIN witness.cosigs c
                  ON c.witness_id = s.witness_id AND c.tree_size = s.last_tree_size
                WHERE s.witness_id = %s
                """,
                (witness_id,),
            ).fetchone()
            if state is None or state["signed_at"] is None:
                raise HTTPException(
                    status_code=404,
                    detail={"code": "NO_COSIGNATURE_YET", "message": "Witness has not cosigned a checkpoint yet."},
                )
            return {
                "witness_id": witness_id,
                "key_id": state["key_id"],
                "cosigned_at": _time(state["signed_at"]),
                "checkpoint": _checkpoint(connection, state["last_tree_size"]),
            }
    except HTTPException:
        raise
    except (psycopg.Error, RuntimeError):
        from .public_api import _db_error

        return _db_error()


@router.get("/v1/witness/{witness_id}/evidence")
def get_evidence(witness_id: str):
    _witness_config(witness_id)
    try:
        with db.connect() as connection:
            rows = connection.execute(
                """
                SELECT * FROM witness.evidence
                WHERE witness_id = %s
                ORDER BY detected_at DESC, evidence_id DESC
                """,
                (witness_id,),
            ).fetchall()
            return {
                "witness_id": witness_id,
                "evidence": [
                    {
                        "evidence_id": row["evidence_id"],
                        "kind": row["kind"],
                        "reason": row["reason"],
                        "message": row["message"],
                        "detected_at": _time(row["detected_at"]),
                        "previous": {
                            "tree_size": row["prev_tree_size"],
                            "root_hash": bytes(row["prev_root"]).hex() if row["prev_root"] else None,
                            "note_body": row["prev_note_body"],
                        } if row["prev_tree_size"] is not None else None,
                        "presented": {
                            "tree_size": row["presented_tree_size"],
                            "root_hash": bytes(row["presented_root"]).hex() if row["presented_root"] else None,
                            "note_body": row["presented_note_body"],
                            "log_key_id": row["presented_log_key_id"],
                            "log_sig": base64.b64encode(bytes(row["presented_log_sig"])).decode("ascii")
                            if row["presented_log_sig"] else None,
                            "log_signed_at": _time(row["presented_log_signed_at"]),
                        },
                        "consistency_path": row["consistency_path"],
                    }
                    for row in rows
                ],
            }
    except (psycopg.Error, RuntimeError):
        from .public_api import _db_error

        return _db_error()

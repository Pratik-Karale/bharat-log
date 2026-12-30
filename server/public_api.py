"""Public, metadata-only log API endpoints."""

from datetime import datetime, timezone

import psycopg
from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import JSONResponse

from . import db, tree_store

router = APIRouter()


def _time(value: datetime | None) -> str | None:
    if value is None:
        return None
    return value.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _checkpoint(connection, size: int | None = None) -> dict:
    if size is None:
        row = connection.execute(
            "SELECT * FROM log.checkpoints ORDER BY tree_size DESC LIMIT 1"
        ).fetchone()
    else:
        row = connection.execute(
            "SELECT * FROM log.checkpoints WHERE tree_size = %s", (size,)
        ).fetchone()
    if row is None:
        raise HTTPException(
            status_code=404,
            detail={"code": "CHECKPOINT_NOT_FOUND", "message": "Checkpoint was not found."},
        )
    cosigs = connection.execute(
        """
        SELECT wc.witness_id, wc.key_id, wc.sig, wc.signed_at
        FROM log.witness_cosigs wc
        WHERE wc.tree_size = %s
        ORDER BY wc.witness_id
        """,
        (row["tree_size"],),
    ).fetchall()
    return {
        "origin": row["note_body"].split("\n", 1)[0],
        "tree_size": row["tree_size"],
        "root_hash": bytes(row["root_hash"]).hex(),
        "note_body": row["note_body"],
        "log_signed_at": _time(row["log_signed_at"]),
        "log_key_id": row["log_key_id"],
        "log_sig": _b64(row["log_sig"]),
        "witnesses": [
            {
                "witness_id": item["witness_id"],
                "key_id": item["key_id"],
                "signed_at": _time(item["signed_at"]),
                "sig": _b64(item["sig"]),
            }
            for item in cosigs
        ],
    }


def _b64(value: bytes) -> str:
    import base64

    return base64.b64encode(bytes(value)).decode("ascii")


def _entry(connection, index: int) -> dict:
    row = connection.execute(
        """
        SELECT e.idx, e.leaf_hash, e.record_type, e.issuer_key_id, e.kind,
               e.prev_index, e.logged_at, successor.idx AS superseded_by_index,
               successor.kind AS superseded_by_kind
        FROM log.entries e
        LEFT JOIN log.entries successor ON successor.prev_index = e.idx
        WHERE e.idx = %s
        """,
        (index,),
    ).fetchone()
    if row is None:
        raise HTTPException(
            status_code=404,
            detail={"code": "INDEX_OUT_OF_RANGE", "message": "No entry exists at that index."},
        )
    status = "current"
    if row["superseded_by_kind"] == "revocation":
        status = "revoked"
    elif row["superseded_by_kind"] == "correction":
        status = "superseded"
    return {
        "index": row["idx"],
        "leaf": bytes(row["leaf_hash"]).hex(),
        "record_type": row["record_type"],
        "issuer_key_id": row["issuer_key_id"],
        "kind": row["kind"],
        "logged_at": _time(row["logged_at"]),
        "prev_index": row["prev_index"],
        "superseded_by_index": row["superseded_by_index"],
        "superseded_by_kind": row["superseded_by_kind"],
        "status": status,
    }


def _parse_integer(
    name: str,
    value: str | None,
    *,
    code: str = "INVALID_INDEX",
    status_code: int = 422,
) -> int:
    try:
        if value is None:
            raise ValueError
        return int(value)
    except (TypeError, ValueError):
        raise HTTPException(
            status_code=status_code,
            detail={"code": code, "message": f"{name} must be an integer."},
        ) from None


@router.get("/v1/checkpoint")
def get_checkpoint(size: str | None = None):
    try:
        requested = _parse_integer("size", size) if size is not None else None
        with db.connect() as connection:
            return _checkpoint(connection, requested)
    except (psycopg.Error, RuntimeError):
        return _db_error()


@router.get("/v1/checkpoints")
def get_checkpoints(
    since_size: int = Query(default=0, ge=0),
    limit: int = Query(default=50, ge=1, le=200),
):
    try:
        with db.connect() as connection:
            rows = connection.execute(
                """
                SELECT tree_size FROM log.checkpoints
                WHERE tree_size > %s ORDER BY tree_size ASC LIMIT %s
                """,
                (since_size, limit + 1),
            ).fetchall()
            latest = connection.execute(
                "SELECT MAX(tree_size) AS latest_size FROM log.checkpoints"
            ).fetchone()["latest_size"]
            has_more = len(rows) > limit
            sizes = [row["tree_size"] for row in rows[:limit]]
            return {
                "latest_size": latest,
                "has_more": has_more,
                "checkpoints": [_checkpoint(connection, item) for item in sizes],
            }
    except (psycopg.Error, RuntimeError):
        return _db_error()


@router.get("/v1/proof/{index}")
def get_proof(index: str, tree_size: str | None = None):
    try:
        requested_index = _parse_integer("index", index)
        with db.connect() as connection:
            checkpoint = _checkpoint(
                connection,
                _parse_integer("tree_size", tree_size) if tree_size is not None else None,
            )
            size = checkpoint["tree_size"]
            if requested_index < 0 or requested_index >= size:
                raise HTTPException(
                    status_code=404,
                    detail={"code": "INDEX_OUT_OF_RANGE", "message": "Index is outside the checkpoint tree."},
                )
            leaf_row = connection.execute(
                "SELECT leaf_hash FROM log.entries WHERE idx = %s", (requested_index,)
            ).fetchone()
            if leaf_row is None:
                raise HTTPException(
                    status_code=404,
                    detail={"code": "INDEX_OUT_OF_RANGE", "message": "No entry exists at that index."},
                )
            path = tree_store.inclusion_path(connection, requested_index, size)
            return {
                "index": requested_index,
                "tree_size": size,
                "root_hash": checkpoint["root_hash"],
                "leaf": bytes(leaf_row["leaf_hash"]).hex(),
                "path": [item.hex() for item in path],
            }
    except HTTPException:
        raise
    except (psycopg.Error, RuntimeError):
        return _db_error()


@router.get("/v1/consistency")
def get_consistency(
    from_size: str = Query(alias="from"),
    to_size: str = Query(alias="to"),
):
    try:
        old_size = _parse_integer("from", from_size, code="INVALID_RANGE", status_code=400)
        new_size = _parse_integer("to", to_size, code="INVALID_RANGE", status_code=400)
        if old_size <= 0 or new_size < old_size:
            raise HTTPException(
                status_code=400,
                detail={"code": "INVALID_RANGE", "message": "Expected 1 <= from <= to."},
            )
        with db.connect() as connection:
            old = _checkpoint(connection, old_size)
            new = _checkpoint(connection, new_size)
            path = (
                []
                if old_size == new_size
                else tree_store.consistency_path(connection, old_size, new_size)
            )
            return {
                "from": old_size,
                "to": new_size,
                "root_from": old["root_hash"],
                "root_to": new["root_hash"],
                "path": [item.hex() for item in path],
            }
    except HTTPException:
        raise
    except (psycopg.Error, RuntimeError):
        return _db_error()


@router.get("/v1/entry/{index}")
def get_entry(index: str):
    try:
        requested_index = _parse_integer("index", index)
        with db.connect() as connection:
            return _entry(connection, requested_index)
    except HTTPException:
        raise
    except (psycopg.Error, RuntimeError):
        return _db_error()


@router.get("/v1/status")
def get_status():
    from .config import get_settings

    settings = get_settings()
    try:
        with db.connect() as connection:
            tree_size = connection.execute(
                "SELECT COALESCE(MAX(idx) + 1, 0) AS tree_size FROM log.entries"
            ).fetchone()["tree_size"]
            latest_row = connection.execute(
                """
                SELECT tree_size, root_hash, log_signed_at
                FROM log.checkpoints ORDER BY tree_size DESC LIMIT 1
                """
            ).fetchone()
            cosigned = connection.execute(
                """
                SELECT witness_id FROM log.witness_cosigs
                WHERE tree_size = %s ORDER BY witness_id
                """,
                (latest_row["tree_size"],),
            ).fetchall() if latest_row else []
            state_rows = connection.execute(
                """
                SELECT s.witness_id, s.key_id, s.last_tree_size, s.last_root,
                       c.signed_at,
                       (SELECT COUNT(*) FROM witness.evidence e
                        WHERE e.witness_id = s.witness_id) AS evidence_count
                FROM witness.state s
                LEFT JOIN witness.cosigs c
                  ON c.witness_id = s.witness_id AND c.tree_size = s.last_tree_size
                ORDER BY s.witness_id
                """
            ).fetchall()
            evidence_rows = connection.execute(
                """
                SELECT evidence_id, witness_id, kind, message, detected_at
                FROM witness.evidence ORDER BY detected_at DESC, evidence_id DESC
                """
            ).fetchall()

        expected = settings.keys.get("witnesses", []) if settings.keys else []
        states = {row["witness_id"]: row for row in state_rows}
        witnesses = []
        for configured in sorted(expected, key=lambda item: item["witness_id"]):
            state = states.get(configured["witness_id"])
            last_size = state["last_tree_size"] if state else None
            witnesses.append({
                "witness_id": configured["witness_id"],
                "key_id": configured["key_id"],
                "last_cosigned_size": last_size,
                "last_cosigned_root": bytes(state["last_root"]).hex() if state else None,
                "last_cosigned_at": _time(state["signed_at"]) if state and state["signed_at"] else None,
                "lag": tree_size - last_size if last_size is not None else tree_size,
                "evidence_count": state["evidence_count"] if state else sum(
                    1 for row in evidence_rows if row["witness_id"] == configured["witness_id"]
                ),
            })
        cosigner_ids = [row["witness_id"] for row in cosigned]
        latest = None
        if latest_row:
            latest = {
                "tree_size": latest_row["tree_size"],
                "root_hash": bytes(latest_row["root_hash"]).hex(),
                "log_signed_at": _time(latest_row["log_signed_at"]),
                "cosigners": cosigner_ids,
                "fully_cosigned": set(item["witness_id"] for item in expected).issubset(cosigner_ids),
            }
        return {
            "tree_size": tree_size,
            "origin": settings.log_origin,
            "server_time": _time(datetime.now(timezone.utc)),
            "witness_threshold": 1,
            "latest_checkpoint": latest,
            "witnesses": witnesses,
            "alerts": [
                {
                    "kind": row["kind"],
                    "witness_id": row["witness_id"],
                    "evidence_id": row["evidence_id"],
                    "detected_at": _time(row["detected_at"]),
                    "message": row["message"],
                }
                for row in evidence_rows
            ],
        }
    except (psycopg.Error, RuntimeError):
        return _db_error()


@router.get("/v1/entries")
def get_entries(before: str | None = None, limit: str = "20"):
    try:
        requested_limit = _parse_integer("limit", limit, code="INVALID_REQUEST")
        if requested_limit < 1 or requested_limit > 100:
            raise HTTPException(
                status_code=422,
                detail={"code": "INVALID_REQUEST", "message": "limit must be between 1 and 100."},
            )
        with db.connect() as connection:
            tree_size = connection.execute(
                "SELECT COALESCE(MAX(idx) + 1, 0) AS tree_size FROM log.entries"
            ).fetchone()["tree_size"]
            requested_before = (
                tree_size if before is None else _parse_integer("before", before, code="INVALID_REQUEST")
            )
            if requested_before < 0:
                raise HTTPException(
                    status_code=422,
                    detail={"code": "INVALID_REQUEST", "message": "before must not be negative."},
                )
            rows = connection.execute(
                "SELECT idx FROM log.entries WHERE idx < %s ORDER BY idx DESC LIMIT %s",
                (requested_before, requested_limit + 1),
            ).fetchall()
            has_more = len(rows) > requested_limit
            items = [
                _entry(connection, row["idx"])
                for row in rows[:requested_limit]
            ]
            return {
                "tree_size": tree_size,
                "has_more": has_more,
                "entries": items,
            }
    except HTTPException:
        raise
    except (psycopg.Error, RuntimeError):
        return _db_error()


def _db_error():
    return JSONResponse(
        status_code=503,
        content={
            "error": {
                "code": "DB_UNAVAILABLE",
                "message": "Database is unavailable.",
                "details": {},
            }
        },
    )

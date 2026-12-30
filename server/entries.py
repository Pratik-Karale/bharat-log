"""Validation and append transaction for programmatic entry submissions."""

import base64
import logging
import re
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import psycopg
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

from . import db, tree_store
from .config import get_settings
from .crypto import (
    ZERO32,
    commitment,
    ecdsa_raw_verify,
    h_fields,
    leaf_hash,
    note_body,
    receipt_code,
)
from .public_api import _checkpoint
from .qr import Receipt, encode_receipt
from .record_types import RECORD_TYPES

router = APIRouter()
IST = ZoneInfo("Asia/Kolkata")
logger = logging.getLogger(__name__)
REQUIRED = {
    "record_type",
    "issuer_key_id",
    "issued_at",
    "fields",
    "salt",
    "h_doc",
    "prev_leaf",
    "kind",
    "link_token",
    "issuer_sig",
}


def _failure(code: str, message: str, status: int = 422, details: dict | None = None):
    raise HTTPException(
        status_code=status,
        detail={"code": code, "message": message, "details": details or {}},
    )


def _parse_hex(name: str, value: object) -> bytes:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{64}", value):
        _failure("INVALID_REQUEST", f"{name} must be 32-byte lowercase hex.")
    return bytes.fromhex(value)


def _validate_payload(payload: object) -> dict:
    if not isinstance(payload, dict):
        _failure("INVALID_REQUEST", "Request body must be a JSON object.")
    if set(payload) != REQUIRED:
        missing = sorted(REQUIRED - set(payload))
        unknown = sorted(set(payload) - REQUIRED)
        _failure(
            "INVALID_REQUEST",
            "Request body has missing or unknown properties.",
            422,
            {"missing": missing, "unknown": unknown},
        )

    record_type = payload["record_type"]
    if not isinstance(record_type, str) or record_type not in RECORD_TYPES:
        _failure("UNKNOWN_RECORD_TYPE", "Unknown record type.", 422)
    schema = RECORD_TYPES[record_type]
    issuer_key_id = payload["issuer_key_id"]
    if issuer_key_id != schema["issuer_key_id"]:
        _failure("ISSUER_KEY_MISMATCH", "Issuer key does not match record type.", 422)

    issued_at = payload["issued_at"]
    try:
        parsed_date = date.fromisoformat(issued_at) if isinstance(issued_at, str) else None
    except ValueError:
        parsed_date = None
    if parsed_date is None or parsed_date.isoformat() != issued_at:
        _failure("INVALID_ISSUED_AT", "issued_at must be a valid YYYY-MM-DD date.", 422)
    if parsed_date > datetime.now(IST).date() + timedelta(days=1):
        _failure("INVALID_ISSUED_AT", "issued_at cannot be more than one day in the future.", 422)

    fields = payload["fields"]
    errors = []
    if not isinstance(fields, dict):
        _failure("INVALID_FIELDS", "fields must be an object.", 422, {"errors": []})
    expected_names = {item["name"] for item in schema["fields"]}
    if set(fields) != expected_names:
        for name in sorted(expected_names - set(fields)):
            errors.append({"field": name, "message": "Field is required."})
        for name in sorted(set(fields) - expected_names):
            errors.append({"field": name, "message": "Field is not part of this record type."})
    for spec in schema["fields"]:
        value = fields.get(spec["name"])
        if not isinstance(value, str):
            errors.append({"field": spec["name"], "message": "Value must be a string."})
        elif spec["kind"] == "enum":
            if value not in spec["values"]:
                errors.append({"field": spec["name"], "message": "Value is not an allowed option."})
        elif not re.fullmatch(spec["pattern"], value):
            errors.append({"field": spec["name"], "message": "Value does not match the required format."})
        elif spec["kind"] == "date":
            try:
                date.fromisoformat(value)
            except ValueError:
                errors.append({"field": spec["name"], "message": "Value is not a real calendar date."})
    if errors:
        _failure("INVALID_FIELDS", "One or more fields are invalid.", 422, {"errors": errors})

    if payload["kind"] not in ("issue", "correction", "revocation"):
        _failure("INVALID_REQUEST", "kind must be issue, correction, or revocation.")
    salt = _parse_hex("salt", payload["salt"])
    h_doc = _parse_hex("h_doc", payload["h_doc"])
    prev_leaf = _parse_hex("prev_leaf", payload["prev_leaf"])
    link_token = _parse_hex("link_token", payload["link_token"])
    try:
        issuer_sig = base64.b64decode(payload["issuer_sig"], validate=True)
    except (ValueError, TypeError):
        _failure("INVALID_REQUEST", "issuer_sig must be valid base64.")
    if len(issuer_sig) != 64:
        _failure("INVALID_REQUEST", "issuer_sig must decode to 64 bytes.")
    if payload["kind"] == "issue" and prev_leaf != ZERO32:
        _failure("INVALID_PREV_RULE", "An issue must use the all-zero prev_leaf.", 422)
    if payload["kind"] != "issue" and prev_leaf == ZERO32:
        _failure("INVALID_PREV_RULE", "A correction or revocation must reference a previous leaf.", 422)

    return {
        "record_type": record_type,
        "issuer_key_id": issuer_key_id,
        "issued_at": parsed_date,
        "fields": fields,
        "salt": salt,
        "h_doc": h_doc,
        "prev_leaf": prev_leaf,
        "kind": payload["kind"],
        "link_token": link_token,
        "issuer_sig": issuer_sig,
    }


def _public_issuer_key(jwk_text: str):
    import json

    jwk = json.loads(jwk_text)

    def decode(value: str) -> bytes:
        return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))

    x = int.from_bytes(decode(jwk["x"]), "big")
    y = int.from_bytes(decode(jwk["y"]), "big")
    return ec.EllipticCurvePublicNumbers(x, y, ec.SECP256R1()).public_key()


def _checkpoint_signing_key(keys: dict):
    from .crypto import mldsa_sign

    entry = keys.get("log") if keys else None
    if not entry or entry.get("alg") != "ML-DSA-44":
        raise RuntimeError("log signing key is not configured")
    try:
        secret_key = base64.b64decode(entry["secret_key"], validate=True)
    except (KeyError, ValueError) as exc:
        raise RuntimeError("log signing key is not configured correctly") from exc
    return entry["key_id"], lambda body: mldsa_sign(secret_key, body)


def _submission_response(connection, entry: dict, payload: dict, checkpoint_size: int):
    proof = tree_store.inclusion_path(connection, entry["index"], checkpoint_size)
    checkpoint = _checkpoint(connection, checkpoint_size)
    qr = encode_receipt(Receipt(
        record_type_code=RECORD_TYPES[entry["record_type"]]["code"],
        index=entry["index"],
        tree_size=checkpoint_size,
        path=tuple(proof),
        root_hash=bytes.fromhex(checkpoint["root_hash"]),
        salt=payload["salt"],
        h_doc=payload["h_doc"],
        prev_leaf=payload["prev_leaf"],
        issuer_sig=payload["issuer_sig"],
    ))
    return {
        "index": entry["index"],
        "tree_size": checkpoint_size,
        "leaf": entry["leaf"].hex(),
        "logged_at": entry["logged_at"].astimezone(ZoneInfo("UTC")).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "kind": entry["kind"],
        "prev_index": entry["prev_index"],
        "proof": [part.hex() for part in proof],
        "checkpoint": checkpoint,
        "receipt": {
            "qr_b64": base64.b64encode(qr).decode("ascii"),
            "qr_len": len(qr),
            "receipt_code": receipt_code(entry["leaf"]),
            "record_type": entry["record_type"],
        },
    }


@router.post("/v1/entries")
async def submit_entry(request: Request):
    try:
        payload = await request.json()
    except (ValueError, UnicodeDecodeError):
        _failure("INVALID_JSON", "Request body must be valid JSON.", 400)
    submission = _validate_payload(payload)
    h_fields_hex = h_fields(submission["fields"]).hex()
    commitment_bytes = commitment(
        submission["record_type"],
        submission["issuer_key_id"],
        submission["issued_at"].isoformat(),
        submission["h_doc"].hex(),
        h_fields_hex,
        submission["prev_leaf"].hex(),
        submission["salt"].hex(),
    )
    leaf = leaf_hash(commitment_bytes)

    settings = get_settings()
    try:
        with db.connect() as connection:
            issuer = connection.execute(
                """
                SELECT public_key, status FROM log.keys
                WHERE key_id = %s AND role = 'issuer'
                """,
                (submission["issuer_key_id"],),
            ).fetchone()
            if issuer is None:
                _failure("UNKNOWN_ISSUER_KEY", "Issuer key is not registered.", 422)
            if issuer["status"] == "revoked":
                _failure("ISSUER_KEY_REVOKED", "Issuer key has been revoked.", 422)
            if issuer["status"] != "active":
                _failure("ISSUER_KEY_NOT_ACTIVE", "Issuer key is not active.", 422)
            if not ecdsa_raw_verify(
                _public_issuer_key(issuer["public_key"]),
                commitment_bytes,
                submission["issuer_sig"],
            ):
                _failure("INVALID_ISSUER_SIG", "Issuer signature is invalid.", 422)

            if submission["kind"] != "issue":
                previous = connection.execute(
                    "SELECT idx, record_type FROM log.entries WHERE leaf_hash = %s",
                    (submission["prev_leaf"],),
                ).fetchone()
                if previous is None:
                    _failure("UNKNOWN_PREV_LEAF", "Previous leaf is not in the log.", 409)

            connection.execute("SELECT pg_advisory_xact_lock(hashtext('bharatlog.log.entries'))")
            existing = connection.execute(
                """
                SELECT idx, logged_at, record_type, issuer_key_id, kind, prev_index, leaf_hash
                FROM log.entries WHERE leaf_hash = %s
                """,
                (leaf,),
            ).fetchone()
            if existing is not None:
                return JSONResponse(
                    status_code=200,
                    content=_submission_response(
                        connection,
                        {
                            "index": existing["idx"],
                            "logged_at": existing["logged_at"],
                            "record_type": existing["record_type"],
                            "issuer_key_id": existing["issuer_key_id"],
                            "kind": existing["kind"],
                            "prev_index": existing["prev_index"],
                            "leaf": bytes(existing["leaf_hash"]),
                        },
                        submission,
                        existing["idx"] + 1,
                    ),
                )

            head = connection.execute(
                """
                SELECT record_type, current_idx, current_leaf, version
                FROM log.heads WHERE link_token = %s
                """,
                (submission["link_token"],),
            ).fetchone()
            if submission["kind"] == "issue" and head is not None:
                _failure(
                    "DUPLICATE_LIVE_RECORD",
                    "A live record already exists for this natural key.",
                    409,
                    {
                        "existing_index": head["current_idx"],
                        "existing_leaf": bytes(head["current_leaf"]).hex(),
                        "existing_version": head["version"],
                    },
                )
            if submission["kind"] != "issue":
                if head is None or head["record_type"] != submission["record_type"]:
                    _failure("LINK_TOKEN_MISMATCH", "The link token does not identify this record chain.", 409)
                if bytes(head["current_leaf"]) != submission["prev_leaf"]:
                    _failure(
                        "DUPLICATE_LIVE_RECORD",
                        "The referenced record is not the current chain head.",
                        409,
                        {
                            "existing_index": head["current_idx"],
                            "existing_leaf": bytes(head["current_leaf"]).hex(),
                            "existing_version": head["version"],
                        },
                    )
                previous = connection.execute(
                    "SELECT idx, record_type FROM log.entries WHERE leaf_hash = %s",
                    (submission["prev_leaf"],),
                ).fetchone()
                if previous is None or previous["record_type"] != submission["record_type"]:
                    _failure("LINK_TOKEN_MISMATCH", "Previous leaf belongs to a different record type.", 409)

            index = connection.execute(
                "SELECT COALESCE(MAX(idx) + 1, 0) AS next_idx FROM log.entries"
            ).fetchone()["next_idx"]
            logged_at = connection.execute("SELECT now() AS logged_at").fetchone()["logged_at"]
            previous_index = head["current_idx"] if submission["kind"] != "issue" else None
            connection.execute(
                """
                INSERT INTO log.entries
                    (idx, leaf_hash, record_type, issuer_key_id, kind, prev_index, logged_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    index,
                    leaf,
                    submission["record_type"],
                    submission["issuer_key_id"],
                    submission["kind"],
                    previous_index,
                    logged_at,
                ),
            )
            tree_store.append_leaf_nodes(connection, index, leaf)
            tree_size = index + 1
            if submission["kind"] == "issue":
                connection.execute(
                    """
                    INSERT INTO log.heads
                        (link_token, record_type, current_idx, current_leaf, version)
                    VALUES (%s, %s, %s, %s, 1)
                    """,
                    (submission["link_token"], submission["record_type"], index, leaf),
                )
            else:
                connection.execute(
                    """
                    UPDATE log.heads
                    SET current_idx = %s, current_leaf = %s, version = version + 1,
                        updated_at = now()
                    WHERE link_token = %s
                    """,
                    (index, leaf, submission["link_token"]),
                )

            root = tree_store.tree_root(connection, tree_size)
            body = note_body(settings.log_origin, tree_size, root)
            log_key_id, sign = _checkpoint_signing_key(settings.keys)
            connection.execute(
                """
                INSERT INTO log.checkpoints
                    (tree_size, root_hash, note_body, log_key_id, log_sig, log_signed_at)
                VALUES (%s, %s, %s, %s, %s, now())
                """,
                (tree_size, root, body, log_key_id, sign(body.encode("utf-8"))),
            )
            response = _submission_response(
                connection,
                {
                    "index": index,
                    "logged_at": logged_at,
                    "record_type": submission["record_type"],
                    "issuer_key_id": submission["issuer_key_id"],
                    "kind": submission["kind"],
                    "prev_index": previous_index,
                    "leaf": leaf,
                },
                submission,
                tree_size,
            )
        from .witnesses import tick_witness

        for configured_witness in settings.keys.get("witnesses", []):
            try:
                tick_witness(configured_witness["witness_id"])
            except Exception:
                logger.warning(
                    "Witness tick failed for configured witness %s.",
                    configured_witness["witness_id"],
                )
        try:
            with db.connect() as connection:
                response["checkpoint"] = _checkpoint(connection, response["tree_size"])
        except (psycopg.Error, RuntimeError):
            logger.warning("Checkpoint refresh after witness ticks failed.")
        return JSONResponse(status_code=201, content=response)
    except HTTPException:
        raise
    except (psycopg.Error, RuntimeError):
        from .public_api import _db_error

        return _db_error()

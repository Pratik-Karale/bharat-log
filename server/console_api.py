"""Authenticated issuer-console API."""

import base64
import json
from datetime import datetime
from uuid import UUID
from zoneinfo import ZoneInfo

import psycopg
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response
from starlette.requests import Request as StarletteRequest

from . import db
from .config import get_settings
from .entries import submit_entry
from .issuer import build_submission
from .public_api import _db_error, _time
from .record_types import RECORD_TYPES
from .record_validation import validate_record_fields

IST = ZoneInfo("Asia/Kolkata")


def _failure(code: str, message: str, status: int = 422, details: dict | None = None):
    raise HTTPException(
        status_code=status,
        detail={"code": code, "message": message, "details": details or {}},
    )


def require_console_token(x_console_token: str | None = Header(default=None, alias="X-Console-Token")):
    expected = get_settings().console_token
    import hmac

    if not expected or not x_console_token or not hmac.compare_digest(x_console_token, expected):
        _failure("CONSOLE_TOKEN_INVALID", "Console token is invalid.", 401)


router = APIRouter(prefix="/issuer-api", dependencies=[Depends(require_console_token)])


def _today_ist() -> str:
    return datetime.now(IST).date().isoformat()


async def _json_body(request: Request) -> dict:
    try:
        body = await request.json()
    except (ValueError, UnicodeDecodeError):
        _failure("INVALID_JSON", "Request body must be valid JSON.", 400)
    if not isinstance(body, dict):
        _failure("INVALID_REQUEST", "Request body must be a JSON object.")
    return body


def _summary(record_type: str, fields: dict) -> str:
    if record_type == "land_extract_7_12":
        return f"GAT {fields['gat_no']}/{fields['hissa']}, {fields['village']} — {fields['holder_name']}"
    if record_type in ("income_certificate", "caste_certificate", "birth_certificate"):
        person = fields.get("applicant_name", fields.get("child_name"))
        return f"{fields['certificate_no']} — {person}"
    if record_type == "rti_reply":
        return f"{fields['registration_no']} — {fields['subject']}"
    return f"{fields['tender_no']} — {fields['work_name']}"


def _status(successor_kind: str | None) -> str:
    if successor_kind == "revocation":
        return "revoked"
    if successor_kind == "correction":
        return "superseded"
    return "current"


def _list_row(row: dict) -> dict:
    fields = row["fields"]
    record_type = row["record_type"]
    return {
        "record_id": str(row["record_id"]),
        "record_type": record_type,
        "record_type_title": RECORD_TYPES[record_type]["title"],
        "issuer_key_id": row["issuer_key_id"],
        "summary": _summary(record_type, fields),
        "index": row["idx"],
        "kind": row["kind"],
        "issued_at": row["issued_at"].isoformat(),
        "logged_at": _time(row["logged_at"]),
        "backfilled": row["backfilled"],
        "status": _status(row["successor_kind"]),
        "superseded_by_index": row["successor_idx"],
        "pdf_url": f"/issuer-api/records/{row['record_id']}/pdf",
    }


def _select_records(connection, where_sql: str = "", params: tuple = (), limit: int | None = None):
    limit_sql = " LIMIT %s" if limit is not None else ""
    query = f"""
        SELECT r.record_id, r.record_type, r.issuer_key_id, r.fields, r.issued_at,
               r.idx, r.kind, e.logged_at, r.backfilled, successor.idx AS successor_idx,
               successor.kind AS successor_kind
        FROM issuer.records r
        JOIN log.entries e ON e.idx = r.idx
        LEFT JOIN log.entries successor ON successor.prev_index = r.idx
        {where_sql}
        ORDER BY r.idx DESC
        {limit_sql}
    """
    return connection.execute(query, params + ((limit,) if limit is not None else ())).fetchall()


async def _append_private(payload: dict, record_id: str):
    encoded = json.dumps(payload, separators=(",", ":"), ensure_ascii=True).encode("ascii")
    received = False

    async def receive():
        nonlocal received
        if received:
            return {"type": "http.request", "body": b"", "more_body": False}
        received = True
        return {"type": "http.request", "body": encoded, "more_body": False}

    request = StarletteRequest(
        {
            "type": "http",
            "method": "POST",
            "path": "/v1/entries",
            "raw_path": b"/v1/entries",
            "query_string": b"",
            "headers": [(b"content-type", b"application/json")],
            "server": ("localhost", 80),
            "client": ("localhost", 0),
            "scheme": "http",
        },
        receive=receive,
    )
    request.state.private_record_id = UUID(record_id)
    try:
        return await submit_entry(request)
    except HTTPException as exc:
        detail = exc.detail if isinstance(exc.detail, dict) else {}
        if detail.get("code") == "DUPLICATE_LIVE_RECORD":
            details = detail.setdefault("details", {})
            existing_index = details.get("existing_index")
            if existing_index is not None:
                try:
                    with db.connect() as connection:
                        existing = connection.execute(
                            "SELECT record_id FROM issuer.records WHERE idx = %s",
                            (existing_index,),
                        ).fetchone()
                    if existing:
                        details["existing_record_id"] = str(existing["record_id"])
                except (psycopg.Error, RuntimeError):
                    return _db_error()
        raise


def _submission_response(response: Response):
    if response.status_code >= 400:
        return response
    content = json.loads(response.body)
    content["receipt"].pop("record_type", None)
    return JSONResponse(status_code=response.status_code, content=content)


@router.post("/issue", status_code=201)
async def issue_record(request: Request):
    body = await _json_body(request)
    if set(body) - {"record_type", "fields", "issued_at"} or "record_type" not in body or "fields" not in body:
        _failure("INVALID_REQUEST", "Request must include record_type and fields only.")
    record_type = body["record_type"]
    if not isinstance(record_type, str) or record_type not in RECORD_TYPES:
        _failure("UNKNOWN_RECORD_TYPE", "Unknown record type.")
    issuer_key_id = RECORD_TYPES[record_type]["issuer_key_id"]
    issued_at = body.get("issued_at", _today_ist())
    parsed_date, fields = validate_record_fields(record_type, issuer_key_id, issued_at, body["fields"])
    try:
        submission, record_id = build_submission(record_type, fields, parsed_date)
    except RuntimeError:
        return JSONResponse(
            status_code=503,
            content={"error": {"code": "INTERNAL", "message": "Issuer signing is unavailable.", "details": {}}},
        )
    response = await _append_private(submission, record_id)
    return _submission_response(response)


@router.get("/records")
def list_records(
    limit: int = Query(default=50, ge=1, le=200),
    record_type: str | None = None,
    status: str | None = None,
    q: str | None = Query(default=None, max_length=100),
):
    if record_type is not None and record_type not in RECORD_TYPES:
        _failure("INVALID_REQUEST", "Unknown record_type filter.")
    if status is not None and status not in ("current", "superseded", "revoked"):
        _failure("INVALID_REQUEST", "status must be current, superseded, or revoked.")
    conditions = []
    params: list = []
    if record_type is not None:
        conditions.append("r.record_type = %s")
        params.append(record_type)
    if status is not None:
        conditions.append(
            "CASE successor.kind WHEN 'correction' THEN 'superseded' "
            "WHEN 'revocation' THEN 'revoked' ELSE 'current' END = %s"
        )
        params.append(status)
    if q:
        pattern = f"%{q}%"
        conditions.append(
            "(r.idx::text ILIKE %s OR r.fields::text ILIKE %s OR r.record_type ILIKE %s)"
        )
        params.extend((pattern, pattern, pattern))
    where_sql = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    try:
        with db.connect() as connection:
            rows = _select_records(connection, where_sql, tuple(params), limit)
            return {"records": [_list_row(row) for row in rows]}
    except (psycopg.Error, RuntimeError):
        return _db_error()


@router.get("/records/{record_id}")
def get_record(record_id: str):
    try:
        record_uuid = UUID(record_id)
    except ValueError:
        _failure("RECORD_NOT_FOUND", "Record was not found.", 404)
    try:
        with db.connect() as connection:
            row = connection.execute(
                """
                SELECT r.*, e.logged_at, successor.idx AS successor_idx,
                       successor.kind AS successor_kind
                FROM issuer.records r
                JOIN log.entries e ON e.idx = r.idx
                LEFT JOIN log.entries successor ON successor.prev_index = r.idx
                WHERE r.record_id = %s
                """,
                (record_uuid,),
            ).fetchone()
            if row is None:
                _failure("RECORD_NOT_FOUND", "Record was not found.", 404)
            chain_rows = connection.execute(
                """
                SELECT r.record_id, r.idx, r.kind, r.issued_at, e.logged_at,
                       r.leaf, successor.kind AS successor_kind
                FROM issuer.records r
                JOIN log.entries e ON e.idx = r.idx
                LEFT JOIN log.entries successor ON successor.prev_index = r.idx
                WHERE r.link_token = %s
                ORDER BY r.idx ASC
                """,
                (row["link_token"],),
            ).fetchall()
            record = _list_row(row)
            record.update(
                {
                    "fields": row["fields"],
                    "leaf": bytes(row["leaf"]).hex(),
                    "prev_leaf": bytes(row["prev_leaf"]).hex(),
                    "prev_index": row["prev_index"],
                    "qr_b64": base64.b64encode(bytes(row["qr"])).decode("ascii"),
                    "receipt_code": row["receipt_code"],
                    "tree_size": row["tree_size"],
                }
            )
            return {
                "record": record,
                "chain": [
                    {
                        "record_id": str(item["record_id"]),
                        "index": item["idx"],
                        "kind": item["kind"],
                        "issued_at": item["issued_at"].isoformat(),
                        "logged_at": _time(item["logged_at"]),
                        "status": _status(item["successor_kind"]),
                        "leaf": bytes(item["leaf"]).hex(),
                    }
                    for item in chain_rows
                ],
            }
    except HTTPException:
        raise
    except (psycopg.Error, RuntimeError):
        return _db_error()


@router.get("/records/{record_id}/pdf")
def get_record_pdf(record_id: str, download: int = Query(default=0, ge=0, le=1)):
    try:
        record_uuid = UUID(record_id)
    except ValueError:
        _failure("RECORD_NOT_FOUND", "Record was not found.", 404)
    try:
        with db.connect() as connection:
            row = connection.execute(
                "SELECT record_type, idx, final_pdf FROM issuer.records WHERE record_id = %s",
                (record_uuid,),
            ).fetchone()
            if row is None:
                _failure("RECORD_NOT_FOUND", "Record was not found.", 404)
            disposition = "attachment" if download else "inline"
            filename = f"bharatlog-{row['record_type']}-{row['idx']}.pdf"
            return Response(
                content=bytes(row["final_pdf"]),
                media_type="application/pdf",
                headers={"Content-Disposition": f'{disposition}; filename="{filename}"'},
            )
    except HTTPException:
        raise
    except (psycopg.Error, RuntimeError):
        return _db_error()


@router.post("/records/{record_id}/correct", status_code=201)
async def correct_record(record_id: str, request: Request):
    try:
        record_uuid = UUID(record_id)
    except ValueError:
        _failure("RECORD_NOT_FOUND", "Record was not found.", 404)
    body = await _json_body(request)
    kind = body.get("kind")
    if kind not in ("correction", "revocation"):
        _failure("INVALID_REQUEST", "kind must be correction or revocation.")
    permitted = {"kind", "issued_at"} if kind == "revocation" else {"kind", "fields", "issued_at"}
    if set(body) - permitted or (kind == "correction" and "fields" not in body):
        _failure("INVALID_REQUEST", "Request properties do not match the correction kind.")
    try:
        with db.connect() as connection:
            previous = connection.execute(
                """
                SELECT r.*, e.leaf_hash, e.idx AS entry_index
                FROM issuer.records r
                JOIN log.entries e ON e.idx = r.idx
                WHERE r.record_id = %s
                """,
                (record_uuid,),
            ).fetchone()
            if previous is None:
                _failure("RECORD_NOT_FOUND", "Record was not found.", 404)
            if previous["superseded_by"] is not None:
                current = connection.execute(
                    """
                    SELECT record_id, idx FROM issuer.records
                    WHERE link_token = %s ORDER BY idx DESC LIMIT 1
                    """,
                    (previous["link_token"],),
                ).fetchone()
                _failure(
                    "RECORD_NOT_CURRENT",
                    "Only the current record can be corrected or revoked.",
                    409,
                    {
                        "current_record_id": str(current["record_id"]) if current else None,
                        "current_index": current["idx"] if current else None,
                    },
                )
            previous = dict(previous)
    except HTTPException:
        raise
    except (psycopg.Error, RuntimeError):
        return _db_error()

    record_type = previous["record_type"]
    issued_at = body.get("issued_at", _today_ist())
    fields_input = previous["fields"] if kind == "revocation" else body["fields"]
    parsed_date, fields = validate_record_fields(
        record_type,
        previous["issuer_key_id"],
        issued_at,
        fields_input,
    )
    if kind == "correction":
        natural_key_fields = RECORD_TYPES[record_type]["natural_key_fields"]
        changed = [
            field for field in natural_key_fields
            if fields[field] != previous["fields"][field]
        ]
        if changed:
            _failure(
                "NATURAL_KEY_IMMUTABLE",
                "Natural-key fields cannot change on correction.",
                details={"fields": changed},
            )
    try:
        submission, new_record_id = build_submission(
            record_type,
            fields,
            parsed_date,
            kind=kind,
            previous={
                "leaf": bytes(previous["leaf_hash"]),
                "link_token": bytes(previous["link_token"]),
            },
        )
    except RuntimeError:
        return JSONResponse(
            status_code=503,
            content={"error": {"code": "INTERNAL", "message": "Issuer signing is unavailable.", "details": {}}},
        )
    response = await _append_private(submission, new_record_id)
    result = _submission_response(response)
    if response.status_code < 400:
        content = json.loads(result.body)
        content["supersedes_index"] = previous["idx"]
        result = JSONResponse(status_code=result.status_code, content=content)
    return result

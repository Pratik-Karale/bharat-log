"""FastAPI application entry point."""

import json
from datetime import datetime, timezone
from pathlib import Path

import psycopg
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import db
from .config import get_settings
from .console_api import router as console_router
from .entries import router as entries_router
from .public_api import router as public_router
from .record_types import public_record_types
from .witnesses import router as witnesses_router

app = FastAPI(
    title="Bharat Log",
    version="1.0.0",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)
app.include_router(public_router)
app.include_router(entries_router)
app.include_router(witnesses_router)
app.include_router(console_router)
PUBLIC_ROOT = (Path(__file__).resolve().parents[1] / "public").resolve()


def _utc_timestamp(value: datetime) -> str:
    return value.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


@app.middleware("http")
async def disable_public_caching(request: Request, call_next):
    response = await call_next(request)
    if (
        request.url.path.startswith("/v1/")
        or request.url.path.startswith("/issuer-api/")
        or request.url.path == "/healthz"
    ):
        response.headers["Cache-Control"] = "no-store"
    if request.url.path.startswith(("/issuer/", "/monitor/")):
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self'; "
            "img-src 'self' data: blob:; frame-src 'self' blob:; connect-src 'self'; "
            "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
        )
    return response


@app.get("/", include_in_schema=False)
def home():
    return RedirectResponse("/monitor/")


@app.get("/issuer", include_in_schema=False)
def issuer_home():
    return RedirectResponse("/issuer/")


@app.get("/monitor", include_in_schema=False)
def monitor_home():
    return RedirectResponse("/monitor/")


@app.exception_handler(StarletteHTTPException)
async def http_error_handler(request: Request, exc: StarletteHTTPException):
    detail = exc.detail
    if isinstance(detail, dict) and "code" in detail:
        error = {
            "code": detail["code"],
            "message": detail.get("message", "Request failed."),
            "details": detail.get("details", {}),
        }
    else:
        error = {
            "code": "NOT_FOUND" if exc.status_code == 404 else "INVALID_REQUEST",
            "message": str(detail),
            "details": {},
        }
    return JSONResponse(status_code=exc.status_code, content={"error": error})


@app.exception_handler(RequestValidationError)
async def validation_error_handler(request: Request, exc: RequestValidationError):
    errors = [
        {"loc": error.get("loc"), "msg": error.get("msg"), "type": error.get("type")}
        for error in exc.errors()
    ]
    return JSONResponse(
        status_code=422,
        content={
            "error": {
                "code": "INVALID_REQUEST",
                "message": "Request parameters are invalid.",
                "details": {"errors": errors},
            }
        },
    )


@app.get("/healthz")
def healthz():
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    try:
        with db.connect() as connection:
            row = connection.execute(
                """
                SELECT
                    COALESCE((SELECT MAX(idx) + 1 FROM log.entries), 0) AS tree_size,
                    (SELECT tree_size FROM log.checkpoints ORDER BY tree_size DESC LIMIT 1)
                        AS latest_checkpoint_size
                """
            ).fetchone()
    except (psycopg.Error, RuntimeError):
        return JSONResponse(
            status_code=503,
            content={
                "ok": False,
                "db": "error",
                "time": now,
                "error": {
                    "code": "DB_UNAVAILABLE",
                    "message": "Database is unavailable.",
                    "details": {},
                },
            },
        )
    return {
        "ok": True,
        "tree_size": row["tree_size"],
        "latest_checkpoint_size": row["latest_checkpoint_size"],
        "db": "ok",
        "time": now,
    }


@app.get("/v1/params")
def params():
    settings = get_settings()
    return {
        "contract": "bharatlog/v1",
        "origin": settings.log_origin,
        "hash": "SHA-256",
        "witness_threshold": 1,
        "verdicts": [
            "VERIFIED",
            "ALTERED",
            "NOT_IN_LOG",
            "STALE_CHECKPOINT",
            "FORK_DETECTED",
            "ISSUER_KEY_REVOKED",
        ],
        "record_types": public_record_types(),
    }


@app.get("/v1/keys")
def keys():
    settings = get_settings()
    try:
        with db.connect() as connection:
            rows = connection.execute(
                """
                SELECT key_id, role, alg, public_key, display_name, record_type,
                       witness_id, status, not_before, revoked_at
                FROM log.keys
                ORDER BY role, witness_id NULLS FIRST, key_id
                """
            ).fetchall()
    except (psycopg.Error, RuntimeError):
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

    log_keys = []
    witness_keys = []
    issuer_keys = []
    for row in rows:
        common = {
            "key_id": row["key_id"],
            "alg": row["alg"],
            "status": row["status"],
            "not_before": row["not_before"].isoformat(),
            "revoked_at": _utc_timestamp(row["revoked_at"]) if row["revoked_at"] else None,
        }
        if row["role"] in ("log", "witness"):
            item = {**common, "public_key": row["public_key"]}
            if row["role"] == "log":
                log_keys.append(item)
            else:
                witness_keys.append({**item, "witness_id": row["witness_id"]})
        else:
            issuer_keys.append({
                **common,
                "record_type": row["record_type"],
                "display_name": row["display_name"],
                "public_jwk": json.loads(row["public_key"]),
            })
    return {
        "origin": settings.log_origin,
        "fetched_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "log_keys": log_keys,
        "witness_keys": witness_keys,
        "issuer_keys": issuer_keys,
    }


@app.get("/{public_path:path}", include_in_schema=False)
def public_file(public_path: str):
    if public_path in ("v1", "issuer-api") or public_path.startswith(("v1/", "issuer-api/")):
        raise HTTPException(
            status_code=404,
            detail={"code": "NOT_FOUND", "message": "Route not found.", "details": {}},
        )
    relative = Path(public_path)
    if relative.is_absolute() or ".." in relative.parts:
        raise HTTPException(status_code=404, detail="Not Found")
    target = (PUBLIC_ROOT / relative).resolve()
    if not target.is_relative_to(PUBLIC_ROOT):
        raise HTTPException(status_code=404, detail="Not Found")
    if target.is_dir():
        target = target / "index.html"
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Not Found")
    return FileResponse(target)

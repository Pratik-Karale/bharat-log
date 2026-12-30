import asyncio

import httpx

from server.config import get_settings
from server.main import app


def get(path: str) -> httpx.Response:
    async def request():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            return await client.get(path)

    return asyncio.run(request())


def test_params_returns_all_contract_record_types():
    response = get("/v1/params")
    assert response.status_code == 200
    body = response.json()
    assert body["contract"] == "bharatlog/v1"
    assert body["witness_threshold"] == 1
    assert list(body["record_types"]) == [
        "income_certificate",
        "caste_certificate",
        "birth_certificate",
        "land_extract_7_12",
        "rti_reply",
        "tender_award",
    ]
    assert response.headers["cache-control"] == "no-store"


def test_health_hides_database_configuration_failures(monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    get_settings.cache_clear()
    try:
        response = get("/healthz")
    finally:
        get_settings.cache_clear()
    assert response.status_code == 503
    body = response.json()
    assert body["db"] == "error"
    assert body["error"]["code"] == "DB_UNAVAILABLE"
    assert "postgresql://" not in response.text


def test_invalid_consistency_range_uses_error_envelope_without_database():
    response = get("/v1/consistency?from=0&to=1")
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "INVALID_RANGE"


def test_unknown_route_and_method_use_error_envelope():
    async def request():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            return await client.get("/v1/unknown"), await client.post("/v1/params")

    missing, wrong_method = asyncio.run(request())
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "NOT_FOUND"
    assert wrong_method.status_code == 405
    assert "error" in wrong_method.json()

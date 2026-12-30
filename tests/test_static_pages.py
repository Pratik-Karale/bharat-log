import asyncio

import httpx

from server.main import app


def test_issuer_and_monitor_pages_are_served_with_same_origin_policy():
    async def request():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            issuer = await client.get("/issuer/")
            monitor = await client.get("/monitor/")
            script = await client.get("/monitor/app.js")
            return issuer, monitor, script

    issuer, monitor, script = asyncio.run(request())
    assert issuer.status_code == monitor.status_code == script.status_code == 200
    assert "Issuer Console" in issuer.text
    assert "Public Monitor" in monitor.text
    assert "text/javascript" in script.headers["content-type"]
    assert "default-src 'self'" in monitor.headers["content-security-policy"]


def test_unknown_api_paths_keep_the_json_error_envelope():
    async def request():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            return await client.get("/v1/not-a-route")

    response = asyncio.run(request())
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "NOT_FOUND"

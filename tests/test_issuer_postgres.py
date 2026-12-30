import asyncio
import base64
import hashlib
import json
import os
from datetime import date
from pathlib import Path

import httpx
import psycopg
import pytest
from psycopg.conninfo import conninfo_to_dict

from scripts.init_registry import initialize_registry
from server.config import get_settings
from server.main import app
from server.pdf import render_body_pdf
from server.qr import decode_receipt

ROOT = Path(__file__).resolve().parents[1]
FIELDS = {
    "certificate_no": "DEMO-INC-2026-004213",
    "application_no": "DEMO-SRN-884210",
    "applicant_name": "RAMESH K JADHAV",
    "annual_income_inr": "120000",
    "financial_year": "2026-27",
    "purpose": "SCHOLARSHIP",
}


@pytest.fixture(scope="module")
def disposable_database():
    database_url = os.getenv("TEST_DATABASE_URL")
    if not database_url:
        pytest.skip("Set TEST_DATABASE_URL to run the disposable Postgres integration test.")
    info = conninfo_to_dict(database_url)
    if info.get("dbname") != "bharatlog_test" or os.getenv("BHARATLOG_TEST_DB_CONFIRM") != "bharatlog_test":
        pytest.fail("The integration fixture only resets a database explicitly confirmed as bharatlog_test.")
    keys_json = os.getenv("KEYS_JSON")
    if not keys_json:
        pytest.fail("KEYS_JSON must contain a fresh test-only key set.")

    patcher = pytest.MonkeyPatch()
    patcher.setenv("DATABASE_URL", database_url)
    patcher.setenv("DIRECT_URL", database_url)
    patcher.setenv("CONSOLE_TOKEN", "integration-test-token")
    patcher.setenv("LOG_ORIGIN", "test.bharat-log.local/log")
    get_settings.cache_clear()
    try:
        schema = (ROOT / "docs" / "server" / "schema.sql").read_text(encoding="utf-8")
        with psycopg.connect(database_url, autocommit=True) as connection:
            connection.execute("DROP SCHEMA IF EXISTS log CASCADE")
            connection.execute("DROP SCHEMA IF EXISTS issuer CASCADE")
            connection.execute("DROP SCHEMA IF EXISTS witness CASCADE")
            connection.execute(schema)
        initialize_registry()
        yield database_url
    finally:
        get_settings.cache_clear()
        patcher.undo()


def test_issue_correct_revoke_and_public_privacy(disposable_database):
    async def run():
        headers = {"X-Console-Token": "integration-test-token"}
        issued_at = date.today().isoformat()
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            issued = await client.post(
                "/issuer-api/issue",
                headers=headers,
                json={"record_type": "income_certificate", "fields": FIELDS, "issued_at": issued_at},
            )
            assert issued.status_code == 201, issued.text
            data = issued.json()
            assert data["index"] == 0
            assert data["tree_size"] == 1
            assert len(data["checkpoint"]["witnesses"]) == 2
            assert data["pdf_url"] == f"/issuer-api/records/{data['record_id']}/pdf"

            records = await client.get("/issuer-api/records", headers=headers)
            assert records.status_code == 200
            assert records.json()["records"][0]["index"] == 0
            assert records.json()["records"][0]["logged_at"]

            detail = await client.get(f"/issuer-api/records/{data['record_id']}", headers=headers)
            assert detail.status_code == 200
            private_record = detail.json()["record"]
            assert private_record["fields"] == FIELDS
            assert len(base64.b64decode(private_record["qr_b64"])) == data["receipt"]["qr_len"]
            assert decode_receipt(base64.b64decode(private_record["qr_b64"])).index == 0

            with psycopg.connect(disposable_database) as connection:
                stored = connection.execute(
                    "SELECT h_doc, final_pdf FROM issuer.records WHERE record_id = %s",
                    (data["record_id"],),
                ).fetchone()
            body_pdf = render_body_pdf("income_certificate", "TEH-HAVELI", date.fromisoformat(issued_at), FIELDS)
            assert bytes(stored[0]) == hashlib.sha256(body_pdf).digest()
            assert bytes(stored[1]).startswith(b"%PDF")
            pdf = await client.get(data["pdf_url"], headers=headers)
            assert pdf.status_code == 200
            assert pdf.headers["content-type"].startswith("application/pdf")
            assert pdf.content == bytes(stored[1])

            duplicate = await client.post(
                "/issuer-api/issue",
                headers=headers,
                json={"record_type": "income_certificate", "fields": FIELDS, "issued_at": issued_at},
            )
            assert duplicate.status_code == 409
            assert duplicate.json()["error"]["details"]["existing_record_id"] == data["record_id"]

            corrected_fields = {**FIELDS, "annual_income_inr": "130000"}
            corrected = await client.post(
                f"/issuer-api/records/{data['record_id']}/correct",
                headers=headers,
                json={"kind": "correction", "fields": corrected_fields, "issued_at": issued_at},
            )
            assert corrected.status_code == 201, corrected.text
            correction_data = corrected.json()
            assert correction_data["supersedes_index"] == 0
            public_old = await client.get("/v1/entry/0")
            assert public_old.json()["status"] == "superseded"

            revoked = await client.post(
                f"/issuer-api/records/{correction_data['record_id']}/correct",
                headers=headers,
                json={"kind": "revocation", "issued_at": issued_at},
            )
            assert revoked.status_code == 201, revoked.text
            public_corrected = await client.get(f"/v1/entry/{correction_data['index']}")
            assert public_corrected.json()["status"] == "revoked"
            public_entries = await client.get("/v1/entries?limit=10")
            encoded_public = json.dumps(public_entries.json())
            assert "RAMESH K JADHAV" not in encoded_public
            assert "annual_income_inr" not in encoded_public

            locked = await client.get(f"/issuer-api/records/{data['record_id']}")
            assert locked.status_code == 401
            assert locked.json()["error"]["code"] == "CONSOLE_TOKEN_INVALID"

    asyncio.run(run())

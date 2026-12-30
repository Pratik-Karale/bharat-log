import asyncio
import base64
import json
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx
import pytest
from fastapi import HTTPException

from server.entries import _validate_payload
from server.main import app

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = json.loads((ROOT / "docs" / "fixtures" / "v1" / "fixtures.json").read_text())


def _payload(fields=None):
    return {
        "record_type": "income_certificate",
        "issuer_key_id": "TEH-HAVELI",
        "issued_at": datetime.now(ZoneInfo("Asia/Kolkata")).date().isoformat(),
        "fields": fields or FIXTURES["records"][0]["fields"],
        "salt": "00" * 32,
        "h_doc": "11" * 32,
        "prev_leaf": "00" * 32,
        "kind": "issue",
        "link_token": "22" * 32,
        "issuer_sig": base64.b64encode(bytes(64)).decode("ascii"),
    }


def test_entry_validation_accepts_fixture_record_fields():
    validated = _validate_payload(_payload())
    assert validated["record_type"] == "income_certificate"
    assert validated["fields"] == FIXTURES["records"][0]["fields"]
    assert len(validated["salt"]) == 32


def test_entry_validation_rejects_noncanonical_values_and_extra_fields():
    fields = dict(FIXTURES["records"][0]["fields"])
    fields["applicant_name"] = "ramesh k jadhav"
    fields["extra"] = "value"
    with pytest.raises(HTTPException) as caught:
        _validate_payload(_payload(fields))
    assert caught.value.status_code == 422
    assert caught.value.detail["code"] == "INVALID_FIELDS"


def test_entry_validation_trims_only_outer_field_whitespace():
    fields = dict(FIXTURES["records"][0]["fields"])
    fields["applicant_name"] = "  RAMESH K JADHAV  "
    validated = _validate_payload(_payload(fields))
    assert validated["fields"]["applicant_name"] == "RAMESH K JADHAV"


def test_entry_route_rejects_unknown_type_without_database_access():
    async def request():
        payload = _payload()
        payload["record_type"] = "unknown"
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            return await client.post("/v1/entries", json=payload)

    response = asyncio.run(request())
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "UNKNOWN_RECORD_TYPE"

import asyncio
import base64
import hashlib
import hmac
from datetime import date
from types import SimpleNamespace

import httpx
from cryptography.hazmat.primitives.asymmetric import ec

from server import console_api, issuer
from server.crypto import commitment, ecdsa_raw_verify, h_fields
from server.main import app
from server.pdf import render_body_pdf

FIELDS = {
    "certificate_no": "DEMO-INC-2026-004213",
    "application_no": "DEMO-SRN-884210",
    "applicant_name": "RAMESH K JADHAV",
    "annual_income_inr": "120000",
    "financial_year": "2026-27",
    "purpose": "SCHOLARSHIP",
}


def _b64url(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def test_issuer_api_rejects_missing_and_wrong_console_tokens(monkeypatch):
    monkeypatch.setattr(
        console_api,
        "get_settings",
        lambda: SimpleNamespace(console_token="test-token"),
    )

    async def request():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            missing = await client.get("/issuer-api/records")
            wrong = await client.get(
                "/issuer-api/records",
                headers={"X-Console-Token": "wrong-token"},
            )
            return missing, wrong

    missing, wrong = asyncio.run(request())
    assert missing.status_code == wrong.status_code == 401
    assert missing.json()["error"]["code"] == "CONSOLE_TOKEN_INVALID"
    assert wrong.json()["error"]["code"] == "CONSOLE_TOKEN_INVALID"


def test_console_token_check_uses_constant_time_compare(monkeypatch):
    monkeypatch.setattr(
        console_api,
        "get_settings",
        lambda: SimpleNamespace(console_token="test-token"),
    )
    calls = []

    def compare_digest(left, right):
        calls.append((left, right))
        return left == right

    monkeypatch.setattr(hmac, "compare_digest", compare_digest)
    console_api.require_console_token("test-token")
    assert calls == [("test-token", "test-token")]


def test_submission_uses_the_body_pdf_hash_and_issuer_signature(monkeypatch):
    private_key = ec.generate_private_key(ec.SECP256R1())
    private_numbers = private_key.private_numbers()
    public_numbers = private_key.public_key().public_numbers()
    public_jwk = {
        "kty": "EC",
        "crv": "P-256",
        "x": _b64url(public_numbers.x.to_bytes(32, "big")),
        "y": _b64url(public_numbers.y.to_bytes(32, "big")),
    }
    key = {
        "key_id": "TEH-HAVELI",
        "record_type": "income_certificate",
        "alg": "ES256",
        "public_jwk": public_jwk,
        "private_jwk": {
            **public_jwk,
            "d": _b64url(private_numbers.private_value.to_bytes(32, "big")),
        },
        "link_key": base64.b64encode(bytes(range(32))).decode("ascii"),
    }
    monkeypatch.setattr(
        issuer,
        "get_settings",
        lambda: SimpleNamespace(keys={"issuers": [key]}),
    )

    payload, record_id = issuer.build_submission(
        "income_certificate",
        FIELDS,
        date(2027, 1, 2),
    )
    expected_body = render_body_pdf("income_certificate", "TEH-HAVELI", date(2027, 1, 2), FIELDS)
    signed_commitment = commitment(
        payload["record_type"],
        payload["issuer_key_id"],
        payload["issued_at"],
        payload["h_doc"],
        h_fields(FIELDS).hex(),
        payload["prev_leaf"],
        payload["salt"],
    )
    signature = base64.b64decode(payload["issuer_sig"])
    public_key = ec.EllipticCurvePublicNumbers(
        public_numbers.x,
        public_numbers.y,
        ec.SECP256R1(),
    ).public_key()

    assert len(record_id) == 36
    assert payload["h_doc"] == hashlib.sha256(expected_body).hexdigest()
    assert ecdsa_raw_verify(public_key, signed_commitment, signature)

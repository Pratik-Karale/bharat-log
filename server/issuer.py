"""Mock-department signing and submission helpers."""

import base64
import hashlib
import hmac
import os
from datetime import date
from uuid import uuid4

from cryptography.hazmat.primitives.asymmetric import ec

from .config import get_settings
from .crypto import ZERO32, commitment, ecdsa_raw_sign, h_fields
from .pdf import render_body_pdf
from .record_types import RECORD_TYPES


def _b64url_decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def _issuer_keys(record_type: str) -> dict:
    settings = get_settings()
    if not settings.keys:
        raise RuntimeError("issuer signing keys are not configured")
    for item in settings.keys.get("issuers", []):
        if item.get("record_type") == record_type:
            return item
    raise RuntimeError("issuer signing key is not configured for this record type")


def _private_key(key: dict):
    try:
        private_value = int.from_bytes(_b64url_decode(key["private_jwk"]["d"]), "big")
        return ec.derive_private_key(private_value, ec.SECP256R1())
    except (KeyError, TypeError, ValueError) as exc:
        raise RuntimeError("issuer signing key is not configured correctly") from exc


def _link_token(key: dict, record_type: str, fields: dict) -> bytes:
    try:
        link_key = base64.b64decode(key["link_key"], validate=True)
    except (KeyError, ValueError, TypeError) as exc:
        raise RuntimeError("issuer link key is not configured correctly") from exc
    if len(link_key) != 32:
        raise RuntimeError("issuer link key is not configured correctly")
    natural_values = "|".join(fields[name] for name in RECORD_TYPES[record_type]["natural_key_fields"])
    message = f"{record_type}|{natural_values}".encode("ascii")
    return hmac.digest(link_key, message, "sha256")


def build_submission(
    record_type: str,
    fields: dict,
    issued_at: date,
    *,
    kind: str = "issue",
    previous: dict | None = None,
) -> tuple[dict, str]:
    if kind not in ("issue", "correction", "revocation"):
        raise ValueError("Unknown record kind")
    key = _issuer_keys(record_type)
    issuer_key_id = RECORD_TYPES[record_type]["issuer_key_id"]
    if key.get("key_id") != issuer_key_id or key.get("alg") != "ES256":
        raise RuntimeError("issuer key does not match the record type")

    salt = os.urandom(32)
    h_doc = hashlib.sha256(
        render_body_pdf(record_type, issuer_key_id, issued_at, fields, kind)
    ).digest()
    if previous is None:
        prev_leaf = ZERO32
        link_token = _link_token(key, record_type, fields)
    else:
        prev_leaf = bytes(previous["leaf"])
        link_token = bytes(previous["link_token"])
        if len(prev_leaf) != 32 or len(link_token) != 32:
            raise RuntimeError("previous record chain data is invalid")

    commit = commitment(
        record_type,
        issuer_key_id,
        issued_at.isoformat(),
        h_doc.hex(),
        h_fields(fields).hex(),
        prev_leaf.hex(),
        salt.hex(),
    )
    signature = ecdsa_raw_sign(_private_key(key), commit)
    payload = {
        "record_type": record_type,
        "issuer_key_id": issuer_key_id,
        "issued_at": issued_at.isoformat(),
        "fields": fields,
        "salt": salt.hex(),
        "h_doc": h_doc.hex(),
        "prev_leaf": prev_leaf.hex(),
        "kind": kind,
        "link_token": link_token.hex(),
        "issuer_sig": base64.b64encode(signature).decode("ascii"),
    }
    return payload, str(uuid4())

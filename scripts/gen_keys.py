#!/usr/bin/env python3
"""Generate a fresh Bharat Log key set and write its JSON to stdout."""

import base64
import json
import os

from cryptography.hazmat.primitives.asymmetric import ec
from dilithium_py.ml_dsa import ML_DSA_44

ISSUERS = (
    ("TEH-HAVELI", "Tehsildar, Haveli", "income_certificate"),
    ("SDO-HAVELI", "SDO, Haveli", "caste_certificate"),
    ("PMC-BIRTH", "PMC Birth & Death Registrar", "birth_certificate"),
    ("REV-HAVELI", "Talathi / Revenue, Haveli", "land_extract_7_12"),
    ("PWD-CPIO", "CPIO, PWD Pune", "rti_reply"),
    ("IRD-TENDER", "Irrigation Department, Pune", "tender_award"),
)


def b64(value: bytes) -> str:
    return base64.b64encode(value).decode("ascii")


def b64u(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def mldsa_entry(key_id: str) -> dict:
    public_key, secret_key = ML_DSA_44.keygen()
    return {
        "key_id": key_id,
        "alg": "ML-DSA-44",
        "public_key": b64(public_key),
        "secret_key": b64(secret_key),
    }


def generate() -> dict:
    keys = {
        "log": mldsa_entry("bharatlog-log-2026"),
        "witnesses": [],
        "issuers": [],
    }
    for witness_id, key_id in (("witness-a", "witness-a-2026"), ("witness-b", "witness-b-2026")):
        keys["witnesses"].append({
            "witness_id": witness_id,
            **mldsa_entry(key_id),
        })

    for key_id, display_name, record_type in ISSUERS:
        private_key = ec.generate_private_key(ec.SECP256R1())
        public_numbers = private_key.public_key().public_numbers()
        private_numbers = private_key.private_numbers()
        public_jwk = {
            "kty": "EC",
            "crv": "P-256",
            "x": b64u(public_numbers.x.to_bytes(32, "big")),
            "y": b64u(public_numbers.y.to_bytes(32, "big")),
        }
        private_jwk = {
            **public_jwk,
            "d": b64u(private_numbers.private_value.to_bytes(32, "big")),
        }
        keys["issuers"].append({
            "key_id": key_id,
            "display_name": display_name,
            "record_type": record_type,
            "alg": "ES256",
            "public_jwk": public_jwk,
            "private_jwk": private_jwk,
            "link_key": b64(os.urandom(32)),
        })
    return keys


if __name__ == "__main__":
    print(json.dumps(generate(), separators=(",", ":")))

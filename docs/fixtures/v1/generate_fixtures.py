#!/usr/bin/env python3
"""Reference fixture generator for Bharat Log contract v1.

Produces:
  fixtures.json         public verification vectors (no secrets)
  TEST-KEYS-ONLY.json   fixture keypairs — NEVER use outside tests

Requirements (test-only):  pip install dilithium-py cryptography

Run from this directory:  python generate_fixtures.py

This file is a reference implementation of docs/CONTRACT.md. Where it and the
contract disagree, the contract wins and this file must be fixed.
"""
import base64
import hashlib
import hmac
import json
import os
from datetime import datetime, timezone

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from dilithium_py.ml_dsa import ML_DSA_44

ORIGIN = "fixtures.bharat-log.test/log"
ZERO32 = bytes(32)
RFC3339 = "%Y-%m-%dT%H:%M:%SZ"


def b64(b: bytes) -> str:
    return base64.b64encode(b).decode()


def b64u(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def jcs(obj) -> str:
    """ASCII-only subset of RFC 8785 used by Bharat Log."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=True)


def h_fields(fields: dict) -> bytes:
    return hashlib.sha256(jcs(fields).encode("ascii")).digest()


def commitment_preimage(record_type, issuer_key_id, issued_at, h_doc, h_fields_hex, prev_leaf_hex, salt_hex) -> str:
    return jcs({
        "v": "bharatlog:v1",
        "record_type": record_type,
        "issuer_key_id": issuer_key_id,
        "issued_at": issued_at,
        "h_doc": h_doc,
        "h_fields": h_fields_hex,
        "prev_leaf": prev_leaf_hex,
        "salt": salt_hex,
    })


def leaf_hash(commitment: bytes) -> bytes:
    return hashlib.sha256(b"\x00" + commitment).digest()


def node_hash(left: bytes, right: bytes) -> bytes:
    return hashlib.sha256(b"\x01" + left + right).digest()


def largest_pow2_less(n: int) -> int:
    k = 1
    while (k << 1) < n:
        k <<= 1
    return k


def mth(leaves: list[bytes]) -> bytes:
    n = len(leaves)
    if n == 0:
        return hashlib.sha256(b"").digest()
    if n == 1:
        return leaves[0]
    k = largest_pow2_less(n)
    return node_hash(mth(leaves[:k]), mth(leaves[k:]))


def inclusion_path(m: int, leaves: list[bytes]) -> list[bytes]:
    n = len(leaves)
    if n == 1:
        return []
    k = largest_pow2_less(n)
    if m < k:
        return inclusion_path(m, leaves[:k]) + [mth(leaves[k:])]
    return inclusion_path(m - k, leaves[k:]) + [mth(leaves[:k])]


def verify_inclusion(leaf: bytes, index: int, tree_size: int, path: list[bytes], root: bytes) -> bool:
    if index >= tree_size:
        return False
    fn, sn, r = index, tree_size - 1, leaf
    for p in path:
        if fn == sn or fn & 1:
            r = node_hash(p, r)
            while fn != 0 and fn & 1 == 0:
                fn >>= 1
                sn >>= 1
        else:
            r = node_hash(r, p)
        fn >>= 1
        sn >>= 1
    return sn == 0 and r == root


def consistency_subproof(m: int, leaves: list[bytes], b: bool) -> list[bytes]:
    n = len(leaves)
    if m == n:
        return [] if b else [mth(leaves)]
    k = largest_pow2_less(n)
    if m <= k:
        return consistency_subproof(m, leaves[:k], b) + [mth(leaves[k:])]
    return consistency_subproof(m - k, leaves[k:], False) + [mth(leaves[:k])]


def consistency_proof(m: int, leaves: list[bytes]) -> list[bytes]:
    return consistency_subproof(m, leaves, True)


def verify_consistency(first: int, second: int, proof: list[bytes], root1: bytes, root2: bytes) -> bool:
    if first == 0 or first > second:
        return False
    if first == second:
        return len(proof) == 0 and root1 == root2
    fn, sn = first - 1, second - 1
    if first & (first - 1) == 0:  # first is a power of two
        r, path = root1, proof
    else:
        r, path = proof[0], proof[1:]
    for c in path:
        if sn == 0:
            return False
        if fn & 1 or fn == sn:
            r = node_hash(c, r)
            while fn != 0 and fn & 1 == 0:
                fn >>= 1
                sn >>= 1
        else:
            r = node_hash(r, c)
        fn >>= 1
        sn >>= 1
    return sn == 0 and r == root2


def note_body(origin: str, tree_size: int, root: bytes) -> str:
    return f"{origin}\n{tree_size}\n{b64(root)}\n"


def ecdsa_raw_sign(priv, msg: bytes) -> bytes:
    der = priv.sign(msg, ec.ECDSA(hashes.SHA256()))
    r, s = decode_dss_signature(der)
    return r.to_bytes(32, "big") + s.to_bytes(32, "big")


def ecdsa_raw_verify(pub, msg: bytes, sig: bytes) -> bool:
    from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
    r = int.from_bytes(sig[:32], "big")
    s = int.from_bytes(sig[32:], "big")
    try:
        pub.verify(encode_dss_signature(r, s), msg, ec.ECDSA(hashes.SHA256()))
        return True
    except Exception:
        return False


CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def receipt_code(leaf: bytes) -> str:
    """First 5 bytes of the leaf -> 8 Crockford base32 chars, shown as XXXX-XXXX."""
    n = int.from_bytes(leaf[:5], "big")
    chars = []
    for _ in range(8):
        chars.append(CROCKFORD[n & 31])
        n >>= 5
    s = "".join(reversed(chars))
    return f"{s[:4]}-{s[4:]}"


RECORD_TYPE_CODES = {
    "income_certificate": 1,
    "caste_certificate": 2,
    "birth_certificate": 3,
    "land_extract_7_12": 4,
    "rti_reply": 5,
    "tender_award": 6,
}

# ---------------------------------------------------------------- issuer data

ISSUERS = [
    ("TEH-HAVELI", "Tehsildar, Haveli", "income_certificate"),
    ("SDO-HAVELI", "SDO, Haveli", "caste_certificate"),
    ("PMC-BIRTH", "PMC Birth & Death Registrar", "birth_certificate"),
    ("REV-HAVELI", "Talathi / Revenue, Haveli", "land_extract_7_12"),
    ("PWD-CPIO", "CPIO, PWD Pune", "rti_reply"),
    ("IRD-TENDER", "Irrigation Department, Pune", "tender_award"),
]

RECORDS = [
    {
        "index": 0,
        "record_type": "income_certificate",
        "issuer_key_id": "TEH-HAVELI",
        "issued_at": "2027-01-02",
        "fields": {
            "certificate_no": "DEMO-INC-2026-004213",
            "application_no": "DEMO-SRN-884210",
            "applicant_name": "RAMESH K JADHAV",
            "annual_income_inr": "120000",
            "financial_year": "2026-27",
            "purpose": "SCHOLARSHIP",
        },
        "natural_key": "DEMO-INC-2026-004213",
        "logged_at": "2027-01-02T05:30:00Z",
    },
    {
        "index": 1,
        "record_type": "land_extract_7_12",
        "issuer_key_id": "REV-HAVELI",
        "issued_at": "2027-01-14",
        "fields": {
            "extract_no": "DEMO-712-2027-000117",
            "village": "BANER",
            "gat_no": "117",
            "hissa": "2",
            "area_hectare": "0.40",
            "holder_name": "SUNITA R PATIL",
            "mutation_no": "M-42",
            "mutation_date": "2026-11-12",
        },
        "natural_key": "BANER|117|2",
        "logged_at": "2027-01-14T06:10:00Z",
    },
    {
        "index": 2,
        "record_type": "rti_reply",
        "issuer_key_id": "PWD-CPIO",
        "issued_at": "2026-12-20",
        "fields": {
            "registration_no": "DEMO-RTI-2026-00417",
            "public_authority": "PWD PUNE",
            "cpio_designation": "DESK OFFICER",
            "reply_date": "2026-12-20",
            "pages": "2",
            "sections_invoked": "NONE",
            "subject": "ROAD REPAIRS 2025-26",
        },
        "natural_key": "DEMO-RTI-2026-00417",
        "logged_at": "2027-01-14T06:12:00Z",
    },
    {
        "index": 3,
        "record_type": "land_extract_7_12",
        "issuer_key_id": "REV-HAVELI",
        "issued_at": "2027-01-20",
        "fields": {
            "extract_no": "DEMO-712-2027-000117",
            "village": "BANER",
            "gat_no": "117",
            "hissa": "2",
            "area_hectare": "0.40",
            "holder_name": "SUNITA RAJESH PATIL",
            "mutation_no": "M-43",
            "mutation_date": "2026-12-20",
        },
        "natural_key": "BANER|117|2",
        "logged_at": "2027-01-20T09:00:00Z",
        "prev_index": 1,
        "kind": "correction",
    },
]


def keygen_all():
    log_pk, log_sk = ML_DSA_44.keygen()
    keys = {
        "warning": "TEST KEYS ONLY — fixture vectors for docs/fixtures/v1. Never deploy.",
        "log": {"key_id": "bharatlog-log-fixture", "alg": "ML-DSA-44",
                "public_key": b64(log_pk), "secret_key": b64(log_sk)},
        "witnesses": [],
        "issuers": [],
    }
    for wid, kid in (("witness-a", "witness-a-fixture"), ("witness-b", "witness-b-fixture")):
        pk, sk = ML_DSA_44.keygen()
        keys["witnesses"].append({"witness_id": wid, "key_id": kid, "alg": "ML-DSA-44",
                                  "public_key": b64(pk), "secret_key": b64(sk)})
    for key_id, display_name, record_type in ISSUERS:
        priv = ec.generate_private_key(ec.SECP256R1())
        nums = priv.public_key().public_numbers()
        jwk_pub = {"kty": "EC", "crv": "P-256",
                   "x": b64u(nums.x.to_bytes(32, "big")), "y": b64u(nums.y.to_bytes(32, "big"))}
        jwk_priv = dict(jwk_pub, d=b64u(priv.private_numbers().private_value.to_bytes(32, "big")))
        link_key = hashlib.sha256(("bharatlog-fixture-link-key/" + key_id).encode()).digest()
        keys["issuers"].append({"key_id": key_id, "display_name": display_name, "record_type": record_type,
                                "alg": "ES256", "public_jwk": jwk_pub, "private_jwk": jwk_priv,
                                "link_key": b64(link_key)})
    return keys


def build():
    keys = keygen_all()
    issuer_by_id = {i["key_id"]: i for i in keys["issuers"]}
    issuer_priv = {}
    for i in keys["issuers"]:
        issuer_priv[i["key_id"]] = ec.derive_private_key(
            int.from_bytes(base64.urlsafe_b64decode(i["private_jwk"]["d"] + "=" * (-len(i["private_jwk"]["d"]) % 4)), "big"),
            ec.SECP256R1())

    records_out = []
    leaves = []
    for r in RECORDS:
        idx = r["index"]
        salt = hashlib.sha256(f"bharatlog-fixture-salt:{idx}".encode()).digest()
        h_doc = hashlib.sha256(f"bharatlog-fixture-body-pdf:{r['record_type']}:{r['natural_key']}:{idx}".encode()).digest()
        prev_leaf = ZERO32 if "prev_index" not in r else leaves[r["prev_index"]]
        hf = h_fields(r["fields"])
        pre = commitment_preimage(r["record_type"], r["issuer_key_id"], r["issued_at"],
                                  h_doc.hex(), hf.hex(), prev_leaf.hex(), salt.hex())
        commitment = hashlib.sha256(pre.encode("ascii")).digest()
        leaf = leaf_hash(commitment)
        sig = ecdsa_raw_sign(issuer_priv[r["issuer_key_id"]], commitment)
        assert ecdsa_raw_verify(_pub_from_jwk(issuer_by_id[r["issuer_key_id"]]["public_jwk"]), commitment, sig)
        link_key = base64.b64decode(issuer_by_id[r["issuer_key_id"]]["link_key"])
        link_token = hmac.new(link_key, f"{r['record_type']}|{r['natural_key']}".encode(), hashlib.sha256).digest()
        leaves.append(leaf)
        records_out.append({
            "index": idx,
            "kind": r.get("kind", "issue"),
            "prev_index": r.get("prev_index"),
            "record_type": r["record_type"],
            "issuer_key_id": r["issuer_key_id"],
            "issued_at": r["issued_at"],
            "fields": r["fields"],
            "salt": salt.hex(),
            "h_doc": h_doc.hex(),
            "prev_leaf": prev_leaf.hex(),
            "h_fields": hf.hex(),
            "commitment_preimage": pre,
            "commitment": commitment.hex(),
            "leaf": leaf.hex(),
            "issuer_sig": b64(sig),
            "link_token": link_token.hex(),
            "logged_at": r["logged_at"],
        })

    roots = {3: mth(leaves[:3]), 4: mth(leaves)}
    checkpoints = {}
    for name, size, stamp in (("A", 3, "2027-01-14T06:15:00Z"), ("B", 4, "2027-01-20T09:05:00Z")):
        root = roots[size]
        body = note_body(ORIGIN, size, root)
        log_sig = ML_DSA_44.sign(base64.b64decode(keys["log"]["secret_key"]), body.encode())
        witnesses = []
        for off, w in enumerate(keys["witnesses"]):
            wsig = ML_DSA_44.sign(base64.b64decode(w["secret_key"]), body.encode())
            witnesses.append({
                "witness_id": w["witness_id"], "key_id": w["key_id"],
                "signed_at": datetime.fromtimestamp(
                    datetime.strptime(stamp, RFC3339).replace(tzinfo=timezone.utc).timestamp() + 2 + off, timezone.utc
                ).strftime(RFC3339),
                "sig": b64(wsig),
            })
        checkpoints[name] = {
            "origin": ORIGIN, "tree_size": size, "root_hash": root.hex(),
            "note_body": body, "log_signed_at": stamp,
            "log_key_id": keys["log"]["key_id"], "log_sig": b64(log_sig),
            "witnesses": witnesses,
        }

    proofs = {}
    proof_specs = [("0@3", 0, 3), ("1@3", 1, 3), ("2@3", 2, 3), ("1@4", 1, 4), ("3@4", 3, 4)]
    for label, m, n in proof_specs:
        p = inclusion_path(m, leaves[:n])
        assert verify_inclusion(leaves[m], m, n, p, roots[n]), label
        proofs[label] = [h.hex() for h in p]

    cons = consistency_proof(3, leaves)
    assert verify_consistency(3, 4, cons, roots[3], roots[4])
    cons_out = {"from": 3, "to": 4, "root_from": roots[3].hex(), "root_to": roots[4].hex(),
                "path": [h.hex() for h in cons]}

    receipts = {}
    for label, pidx, size, p_label, cp in (("R1_idx1_at_3", 1, 3, "1@3", "A"), ("R3_idx3_at_4", 3, 4, "3@4", "B")):
        rec = records_out[pidx]
        path = [bytes.fromhex(h) for h in proofs[p_label]]
        root = roots[size]
        qr = bytearray()
        qr += bytes([1, RECORD_TYPE_CODES[rec["record_type"]]])
        qr += pidx.to_bytes(4, "big")
        qr += size.to_bytes(4, "big")
        qr += bytes([len(path)])
        for h in path:
            qr += h
        qr += root
        qr += bytes.fromhex(rec["salt"])
        qr += bytes.fromhex(rec["h_doc"])
        qr += bytes.fromhex(rec["prev_leaf"])
        qr += base64.b64decode(rec["issuer_sig"])
        assert len(qr) == 203 + 32 * len(path)
        receipts[label] = {
            "index": pidx, "tree_size": size, "checkpoint": cp, "proof_label": p_label,
            "qr_len": len(qr), "qr_b64": b64(bytes(qr)), "qr_hex": qr.hex(),
            "receipt_code": receipt_code(bytes.fromhex(rec["leaf"])),
        }

    return keys, {
        "meta": {
            "fixture_version": "v1",
            "contract": "docs/CONTRACT.md (v1)",
            "origin": ORIGIN,
            "warning": "Synthetic data. Fixture keys are TEST ONLY.",
            "notes": "Use TEST-KEYS-ONLY.json to re-sign if you need more vectors; never deploy those keys.",
        },
        "record_types": RECORD_TYPE_CODES,
        "tree": {"size": 4, "leaf_hashes": [l.hex() for l in leaves],
                 "roots": {str(k): v.hex() for k, v in roots.items()}},
        "records": records_out,
        "checkpoints": checkpoints,
        "proofs": proofs,
        "consistency": {"3->4": cons_out, "3->3": {"from": 3, "to": 3, "root_from": roots[3].hex(), "root_to": roots[3].hex(), "path": []}},
        "receipts": receipts,
    }


def _pub_from_jwk(jwk):
    def d(s):
        return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))
    return ec.EllipticCurvePublicNumbers(int.from_bytes(d(jwk["x"]), "big"), int.from_bytes(d(jwk["y"]), "big"), ec.SECP256R1()).public_key()


if __name__ == "__main__":
    keys, fixtures = build()
    here = os.path.dirname(os.path.abspath(__file__))
    with open(os.path.join(here, "TEST-KEYS-ONLY.json"), "w") as f:
        json.dump(keys, f, indent=2)
        f.write("\n")
    with open(os.path.join(here, "fixtures.json"), "w") as f:
        json.dump(fixtures, f, indent=2)
        f.write("\n")
    print("wrote fixtures.json and TEST-KEYS-ONLY.json")
    print("leaf[1] =", fixtures["records"][1]["leaf"])
    print("root@3  =", fixtures["tree"]["roots"]["3"])
    print("root@4  =", fixtures["tree"]["roots"]["4"])

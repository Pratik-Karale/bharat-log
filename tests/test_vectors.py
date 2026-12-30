import base64
import json
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric import ec
from dilithium_py.ml_dsa import ML_DSA_44
import pytest

from scripts.gen_keys import generate
from scripts.init_registry import public_key_rows
from server.crypto import (
    commitment_preimage,
    ecdsa_raw_sign,
    ecdsa_raw_verify,
    h_fields,
    inclusion_path,
    jcs,
    leaf_hash,
    mldsa_sign,
    mldsa_verify,
    mth,
    note_body,
    receipt_code,
    verify_consistency,
    verify_inclusion,
    consistency_proof,
)
from server.qr import decode_receipt, encode_receipt

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = json.loads((ROOT / "docs" / "fixtures" / "v1" / "fixtures.json").read_text())
TEST_KEYS = json.loads((ROOT / "docs" / "fixtures" / "v1" / "TEST-KEYS-ONLY.json").read_text())


def _b64(value: str) -> bytes:
    return base64.b64decode(value)


def _b64u(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def _issuer_public(jwk: dict):
    return ec.EllipticCurvePublicNumbers(
        int.from_bytes(_b64u(jwk["x"]), "big"),
        int.from_bytes(_b64u(jwk["y"]), "big"),
        ec.SECP256R1(),
    ).public_key()


def test_fixture_hashes_and_preimages():
    for record in FIXTURES["records"]:
        assert h_fields(record["fields"]).hex() == record["h_fields"]
        preimage = commitment_preimage(
            record["record_type"],
            record["issuer_key_id"],
            record["issued_at"],
            record["h_doc"],
            record["h_fields"],
            record["prev_leaf"],
            record["salt"],
        )
        assert preimage == record["commitment_preimage"]
        import hashlib

        assert hashlib.sha256(preimage.encode("ascii")).hexdigest() == record["commitment"]
        assert leaf_hash(bytes.fromhex(record["commitment"])).hex() == record["leaf"]


def test_fixture_tree_and_inclusion_proofs():
    leaves = [bytes.fromhex(value) for value in FIXTURES["tree"]["leaf_hashes"]]
    assert mth(leaves[:3]).hex() == FIXTURES["tree"]["roots"]["3"]
    assert mth(leaves).hex() == FIXTURES["tree"]["roots"]["4"]
    for label, (index, size) in {
        "0@3": (0, 3), "1@3": (1, 3), "2@3": (2, 3),
        "1@4": (1, 4), "3@4": (3, 4),
    }.items():
        path = inclusion_path(index, leaves[:size])
        assert [part.hex() for part in path] == FIXTURES["proofs"][label]
        assert verify_inclusion(leaves[index], index, size, path, mth(leaves[:size]))
        assert not verify_inclusion(leaves[index], index, size, path[:-1], mth(leaves[:size])) if path else True


def test_fixture_consistency_proofs():
    leaves = [bytes.fromhex(value) for value in FIXTURES["tree"]["leaf_hashes"]]
    proof = consistency_proof(3, leaves)
    vector = FIXTURES["consistency"]["3->4"]
    assert [part.hex() for part in proof] == vector["path"]
    assert verify_consistency(3, 4, proof, bytes.fromhex(vector["root_from"]), bytes.fromhex(vector["root_to"]))
    assert not verify_consistency(3, 4, proof[:-1], bytes.fromhex(vector["root_from"]), bytes.fromhex(vector["root_to"]))


def test_fixture_checkpoint_signatures():
    origin = FIXTURES["meta"]["origin"]
    log_key = TEST_KEYS["log"]
    witnesses = {item["witness_id"]: item for item in TEST_KEYS["witnesses"]}
    for checkpoint in FIXTURES["checkpoints"].values():
        body = note_body(origin, checkpoint["tree_size"], bytes.fromhex(checkpoint["root_hash"]))
        assert body == checkpoint["note_body"]
        assert mldsa_verify(_b64(log_key["public_key"]), body.encode(), _b64(checkpoint["log_sig"]))
        for signature in checkpoint["witnesses"]:
            key = next(item for item in TEST_KEYS["witnesses"] if item["key_id"] == signature["key_id"])
            assert mldsa_verify(_b64(key["public_key"]), body.encode(), _b64(signature["sig"]))


def test_fixture_receipts_and_codes_round_trip():
    for label, receipt_data in FIXTURES["receipts"].items():
        raw = _b64(receipt_data["qr_b64"])
        decoded = decode_receipt(raw)
        assert encode_receipt(decoded) == raw
        assert raw.hex() == receipt_data["qr_hex"]
        assert len(raw) == receipt_data["qr_len"]
        record = FIXTURES["records"][receipt_data["index"]]
        assert receipt_code(bytes.fromhex(record["leaf"])) == receipt_data["receipt_code"]


def test_fixture_issuer_signatures():
    issuers = {item["key_id"]: item for item in TEST_KEYS["issuers"]}
    for record in FIXTURES["records"]:
        signature = _b64(record["issuer_sig"])
        assert ecdsa_raw_verify(
            _issuer_public(issuers[record["issuer_key_id"]]["public_jwk"]),
            bytes.fromhex(record["commitment"]),
            signature,
        )


def test_signatures_from_our_helpers_verify():
    log_pk, log_sk = ML_DSA_44.keygen()
    message = b"bharatlog test signature"
    signature = mldsa_sign(log_sk, message)
    assert mldsa_verify(log_pk, message, signature)
    assert not mldsa_verify(log_pk, message + b"!", signature)

    private_key = ec.generate_private_key(ec.SECP256R1())
    raw = ecdsa_raw_sign(private_key, message)
    assert len(raw) == 64
    assert ecdsa_raw_verify(private_key.public_key(), message, raw)
    assert not ecdsa_raw_verify(private_key.public_key(), message + b"!", raw)


def test_jcs_contract_ascii_serialization():
    assert jcs({"z": "1", "a": "2"}) == '{"a":"2","z":"1"}'


def test_generated_key_set_has_contract_shape():
    keys = generate()
    assert len(_b64(keys["log"]["public_key"])) == 1312
    assert len(_b64(keys["log"]["secret_key"])) == 2560
    assert [item["witness_id"] for item in keys["witnesses"]] == ["witness-a", "witness-b"]
    assert len(keys["issuers"]) == 6
    assert all(len(_b64(item["link_key"])) == 32 for item in keys["issuers"])
    rows = list(public_key_rows(keys))
    assert len(rows) == 9
    assert all("secret_key" not in row and "private_jwk" not in row and "link_key" not in row for row in rows)


def test_receipt_decoder_rejects_malformed_payloads():
    sample = _b64(FIXTURES["receipts"]["R1_idx1_at_3"]["qr_b64"])
    with pytest.raises(ValueError):
        decode_receipt(bytes([2]) + sample[1:])
    with pytest.raises(ValueError):
        decode_receipt(sample + b"\x00")
    with pytest.raises(ValueError):
        decode_receipt(sample[:-1])

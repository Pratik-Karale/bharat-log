"""Contract v1 hashing, Merkle proofs, signatures, and receipt codes."""

import base64
import hashlib
import json
from typing import Sequence

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import (
    decode_dss_signature,
    encode_dss_signature,
)
from dilithium_py.ml_dsa import ML_DSA_44

ZERO32 = bytes(32)
CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def jcs(value: object) -> str:
    """Serialize the ASCII-only contract subset of RFC 8785."""
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True)


def sha256(data: bytes) -> bytes:
    return hashlib.sha256(data).digest()


def h_fields(fields: dict) -> bytes:
    return sha256(jcs(fields).encode("ascii"))


def commitment_preimage(
    record_type: str,
    issuer_key_id: str,
    issued_at: str,
    h_doc: str,
    h_fields_hex: str,
    prev_leaf_hex: str,
    salt_hex: str,
) -> str:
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


def commitment(*args: str) -> bytes:
    return sha256(commitment_preimage(*args).encode("ascii"))


def leaf_hash(commitment_bytes: bytes) -> bytes:
    return sha256(b"\x00" + commitment_bytes)


def node_hash(left: bytes, right: bytes) -> bytes:
    if len(left) != 32 or len(right) != 32:
        raise ValueError("Merkle nodes must be 32 bytes")
    return sha256(b"\x01" + left + right)


def largest_pow2_less(n: int) -> int:
    if n <= 1:
        raise ValueError("n must be greater than 1")
    return 1 << ((n - 1).bit_length() - 1)


def mth(leaves: Sequence[bytes]) -> bytes:
    n = len(leaves)
    if n == 0:
        return sha256(b"")
    if n == 1:
        if len(leaves[0]) != 32:
            raise ValueError("Merkle leaves must be 32 bytes")
        return leaves[0]
    split = largest_pow2_less(n)
    return node_hash(mth(leaves[:split]), mth(leaves[split:]))


def inclusion_path(index: int, leaves: Sequence[bytes]) -> list[bytes]:
    size = len(leaves)
    if index < 0 or index >= size:
        raise ValueError("index is outside the tree")
    if size == 1:
        return []
    split = largest_pow2_less(size)
    if index < split:
        return inclusion_path(index, leaves[:split]) + [mth(leaves[split:])]
    return inclusion_path(index - split, leaves[split:]) + [mth(leaves[:split])]


def verify_inclusion(
    leaf: bytes, index: int, tree_size: int, path: Sequence[bytes], root: bytes
) -> bool:
    if index < 0 or tree_size <= 0 or index >= tree_size:
        return False
    if len(leaf) != 32 or len(root) != 32 or any(len(item) != 32 for item in path):
        return False
    fn, sn, result = index, tree_size - 1, leaf
    for sibling in path:
        if fn == sn or fn & 1:
            result = node_hash(sibling, result)
            while fn != 0 and not fn & 1:
                fn >>= 1
                sn >>= 1
        else:
            result = node_hash(result, sibling)
        fn >>= 1
        sn >>= 1
    return sn == 0 and result == root


def consistency_subproof(old_size: int, leaves: Sequence[bytes], complete: bool) -> list[bytes]:
    size = len(leaves)
    if old_size <= 0 or old_size > size:
        raise ValueError("old_size must be within the non-empty tree")
    if old_size == size:
        return [] if complete else [mth(leaves)]
    split = largest_pow2_less(size)
    if old_size <= split:
        return consistency_subproof(old_size, leaves[:split], complete) + [mth(leaves[split:])]
    return consistency_subproof(old_size - split, leaves[split:], False) + [mth(leaves[:split])]


def consistency_proof(old_size: int, leaves: Sequence[bytes]) -> list[bytes]:
    return consistency_subproof(old_size, leaves, True)


def verify_consistency(
    first: int, second: int, proof: Sequence[bytes], root1: bytes, root2: bytes
) -> bool:
    if first <= 0 or first > second or len(root1) != 32 or len(root2) != 32:
        return False
    if first == second:
        return not proof and root1 == root2
    if not proof or any(len(item) != 32 for item in proof):
        return False
    fn, sn = first - 1, second - 1
    while fn & 1:
        fn >>= 1
        sn >>= 1
    if fn == 0:
        first_result = second_result = root1
        path = proof
    else:
        first_result = second_result = proof[0]
        path = proof[1:]
    for sibling in path:
        if sn == 0:
            return False
        if fn & 1 or fn == sn:
            first_result = node_hash(sibling, first_result)
            second_result = node_hash(sibling, second_result)
            while fn != 0 and not fn & 1:
                fn >>= 1
                sn >>= 1
        else:
            second_result = node_hash(second_result, sibling)
        fn >>= 1
        sn >>= 1
    return first_result == root1 and second_result == root2


def note_body(origin: str, tree_size: int, root: bytes) -> str:
    if tree_size < 1 or len(root) != 32:
        raise ValueError("invalid checkpoint size or root")
    encoded_root = base64.b64encode(root).decode("ascii")
    return f"{origin}\n{tree_size}\n{encoded_root}\n"


def ecdsa_raw_sign(private_key: ec.EllipticCurvePrivateKey, message: bytes) -> bytes:
    der = private_key.sign(message, ec.ECDSA(hashes.SHA256()))
    r, s = decode_dss_signature(der)
    return r.to_bytes(32, "big") + s.to_bytes(32, "big")


def ecdsa_raw_verify(
    public_key: ec.EllipticCurvePublicKey, message: bytes, signature: bytes
) -> bool:
    if len(signature) != 64:
        return False
    r = int.from_bytes(signature[:32], "big")
    s = int.from_bytes(signature[32:], "big")
    try:
        public_key.verify(
            encode_dss_signature(r, s), message, ec.ECDSA(hashes.SHA256())
        )
        return True
    except (InvalidSignature, ValueError):
        return False


def mldsa_sign(secret_key: bytes, message: bytes) -> bytes:
    return ML_DSA_44.sign(secret_key, message)


def mldsa_verify(public_key: bytes, message: bytes, signature: bytes) -> bool:
    if len(public_key) != 1312 or len(signature) != 2420:
        return False
    try:
        return bool(ML_DSA_44.verify(public_key, message, signature))
    except ValueError:
        return False


def receipt_code(leaf: bytes) -> str:
    if len(leaf) != 32:
        raise ValueError("leaf must be 32 bytes")
    value = int.from_bytes(leaf[:5], "big")
    chars = []
    for _ in range(8):
        chars.append(CROCKFORD[value & 31])
        value >>= 5
    result = "".join(reversed(chars))
    return f"{result[:4]}-{result[4:]}"

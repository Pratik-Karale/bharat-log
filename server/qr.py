"""Binary QR receipt encoding for contract v1."""

import base64
from dataclasses import dataclass

from .record_types import RECORD_TYPES

FIXED_LENGTH = 203
MAX_PATH_LENGTH = 32
_TYPE_CODES = {item["code"]: name for name, item in RECORD_TYPES.items()}


@dataclass(frozen=True)
class Receipt:
    record_type_code: int
    index: int
    tree_size: int
    path: tuple[bytes, ...]
    root_hash: bytes
    salt: bytes
    h_doc: bytes
    prev_leaf: bytes
    issuer_sig: bytes


def encode_receipt(receipt: Receipt) -> bytes:
    if receipt.record_type_code not in _TYPE_CODES:
        raise ValueError("unknown record type code")
    if not 0 <= receipt.index <= 0xFFFFFFFF:
        raise ValueError("index is outside uint32")
    if not 0 <= receipt.tree_size <= 0xFFFFFFFF or receipt.index >= receipt.tree_size:
        raise ValueError("tree_size is invalid for index")
    if len(receipt.path) > MAX_PATH_LENGTH:
        raise ValueError("inclusion path is too long")
    values = (receipt.root_hash, receipt.salt, receipt.h_doc, receipt.prev_leaf)
    if any(len(value) != 32 for value in values):
        raise ValueError("receipt hashes and salt must be 32 bytes")
    if any(len(value) != 32 for value in receipt.path) or len(receipt.issuer_sig) != 64:
        raise ValueError("invalid path hash or issuer signature length")
    body = bytearray((1, receipt.record_type_code))
    body.extend(receipt.index.to_bytes(4, "big"))
    body.extend(receipt.tree_size.to_bytes(4, "big"))
    body.append(len(receipt.path))
    body.extend(b"".join(receipt.path))
    body.extend(receipt.root_hash)
    body.extend(receipt.salt)
    body.extend(receipt.h_doc)
    body.extend(receipt.prev_leaf)
    body.extend(receipt.issuer_sig)
    return bytes(body)


def decode_receipt(data: bytes) -> Receipt:
    if len(data) < FIXED_LENGTH:
        raise ValueError("receipt is truncated")
    if data[0] != 1:
        raise ValueError("unsupported receipt version")
    if data[1] not in _TYPE_CODES:
        raise ValueError("unknown record type code")
    path_length = data[10]
    if path_length > MAX_PATH_LENGTH or len(data) != FIXED_LENGTH + 32 * path_length:
        raise ValueError("receipt path length does not match payload")
    index = int.from_bytes(data[2:6], "big")
    tree_size = int.from_bytes(data[6:10], "big")
    if tree_size == 0 or index >= tree_size:
        raise ValueError("receipt index is outside tree")
    offset = 11
    path = tuple(data[offset + i * 32:offset + (i + 1) * 32] for i in range(path_length))
    offset += 32 * path_length
    root_hash = data[offset:offset + 32]
    salt = data[offset + 32:offset + 64]
    h_doc = data[offset + 64:offset + 96]
    prev_leaf = data[offset + 96:offset + 128]
    issuer_sig = data[offset + 128:offset + 192]
    if len(issuer_sig) != 64:
        raise ValueError("receipt is truncated")
    return Receipt(
        record_type_code=data[1],
        index=index,
        tree_size=tree_size,
        path=path,
        root_hash=root_hash,
        salt=salt,
        h_doc=h_doc,
        prev_leaf=prev_leaf,
        issuer_sig=issuer_sig,
    )


def encode_receipt_b64(receipt: Receipt) -> str:
    return base64.b64encode(encode_receipt(receipt)).decode("ascii")


def decode_receipt_b64(value: str) -> Receipt:
    try:
        raw = base64.b64decode(value, validate=True)
    except (ValueError, base64.binascii.Error) as exc:
        raise ValueError("receipt is not valid base64") from exc
    return decode_receipt(raw)


def record_type_for_code(code: int) -> str:
    try:
        return _TYPE_CODES[code]
    except KeyError as exc:
        raise ValueError("unknown record type code") from exc

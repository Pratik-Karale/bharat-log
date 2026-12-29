# Golden fixtures — contract v1

Normative test vectors for `docs/CONTRACT.md`. Both server and verifier tests must pass against these.

```
v1/
├── fixtures.json          public vectors: records → leaves → tree → checkpoints → proofs → receipts (QR)
├── TEST-KEYS-ONLY.json    fixture keypairs — TEST ONLY, never deploy, never copy into KEYS_JSON
└── generate_fixtures.py   reference generator (Python 3.12; pip install dilithium-py cryptography)
```

## What is inside `fixtures.json`

| Key | Contents |
|---|---|
| `meta` | fixture version, origin `fixtures.bharat-log.test/log`, warnings |
| `tree` | 4 leaves, roots at size 3 (`823c77…0b5f`) and size 4 (`23c847…83f7`) |
| `records[0..3]` | one entry per sample: inputs (`fields`, `salt`, `h_doc`, `prev_leaf`, `issued_at`) and every intermediate value (`h_fields`, `commitment_preimage`, `commitment`, `leaf`, `issuer_sig`, `link_token`) |
| `checkpoints.A` | tree_size 3 — log sig + witness-a + witness-b sigs over the note body |
| `checkpoints.B` | tree_size 4 — same, after the correction entry |
| `proofs` | inclusion paths `0@3`, `1@3`, `2@3`, `1@4`, `3@4` |
| `consistency["3->4"]` | consistency proof from size 3 to size 4 |
| `receipts` | `R1_idx1_at_3` (index 1, tree 3) and `R3_idx3_at_4` (index 3, tree 4, correction) — raw QR bytes as `qr_b64`, `qr_hex`, `qr_len`, `receipt_code` |

## The four records

| idx | record_type | issuer | note |
|---|---|---|---|
| 0 | `income_certificate` | `TEH-HAVELI` | first version |
| 1 | `land_extract_7_12` | `REV-HAVELI` | first version, sample `R1` |
| 2 | `rti_reply` | `PWD-CPIO` | first version |
| 3 | `land_extract_7_12` | `REV-HAVELI` | **correction** of index 1 (`prev_leaf = leaf[1]`, same `link_token`, `holder_name` → `SUNITA RAJESH PATIL`, `mutation_no` → `M-43`), sample `R3` |

`h_doc` in the fixtures is `SHA-256("bharatlog-fixture-body-pdf:<record_type>:<natural_key>:<idx>")` — a stand-in for a real body PDF; the verifier never sees the PDF and treats `h_doc` as opaque bytes from the QR.

## How to use them

- **Verifier (P2):** load keys from `TEST-KEYS-ONLY.json` (public halves only), load checkpoints A and B, decode `qr_b64`, type the record's fields, run `VERIFY.md` → expect `VERIFIED`. Then flip one field → `ALTERED`; use checkpoint B for a size-3 receipt → `FORK_DETECTED` (after removing checkpoint A); empty cache → `STALE_CHECKPOINT`.
- **Server (P1):** your `h_fields`, `commitment`, `leaf`, root, proof, consistency and `note_body` outputs must equal the fixture byte-for-byte; your signature verification must accept the fixture signatures; your generator's outputs must verify under the fixture public keys.

## Regenerating

```
cd docs/fixtures/v1
pip install dilithium-py cryptography
python generate_fixtures.py
```

Keys change on every run (so signatures change); `leaf` hashes and roots do **not** (they depend only on the record inputs). Commit the regenerated files together with any contract change.

## Cross-check status (2026-12-29, reference generator)

- `dilithium-py` ↔ `@noble/post-quantum` 0.8.1 ML-DSA-44 verify in both directions.
- Python `cryptography` ECDSA P-256 raw `r‖s` ↔ WebCrypto ECDSA P-256 verify in both directions.
- `R1_idx1_at_3` fully verified in Node 26: QR decode → `h_fields` → commitment → leaf → fold → root == checkpoint A root; log + both witness sigs; issuer sig via WebCrypto; receipt code `WQAC-SE31`.

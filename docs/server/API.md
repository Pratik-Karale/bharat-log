# Server API

Normative shapes for everything the FastAPI function serves. Types and hashes are defined in [`../CONTRACT.md`](../CONTRACT.md). Base URL = the deployment origin (`http://localhost:8000` locally).

- All bodies are JSON UTF-8. Errors use `{"error": {"code": "...", "message": "...", "details": {...}}}` with the listed HTTP status.
- `GET` endpoints are public and cache-busting friendly: `Cache-Control: no-store`.
- `/issuer-api/*` requires header `X-Console-Token: <CONSOLE_TOKEN>` (constant-time compare). Missing/wrong → `401 CONSOLE_TOKEN_INVALID`.
- On Vercel, every non-static path is forwarded to `api/index.py` by the FastAPI framework preset with the original path (there are no `rewrites` in `vercel.json` — see [`docs/hosting/VERCEL.md`](../hosting/VERCEL.md)). Locally, FastAPI serves the same paths directly.
- Unknown witness id / record id / index → `404` with the code named under each endpoint.

---

## 1. Health & discovery

### `GET /healthz` → 200

```json
{ "ok": true, "tree_size": 1042, "latest_checkpoint_size": 1042, "db": "ok", "time": "2027-01-14T06:20:00Z" }
```

`db: "ok"` only if `SELECT 1` succeeds. On DB failure → 503 `{"ok": false, "db": "error", "error": {"code":"DB_UNAVAILABLE", ...}}`. Never leaks connection details.

### `GET /v1/params` → 200

```json
{
  "contract": "bharatlog/v1",
  "origin": "bharat-log.vercel.app/log",
  "hash": "SHA-256",
  "witness_threshold": 1,
  "verdicts": ["VERIFIED", "ALTERED", "NOT_IN_LOG", "STALE_CHECKPOINT", "FORK_DETECTED", "ISSUER_KEY_REVOKED"],
  "record_types": {
    "land_extract_7_12": {
      "code": 4,
      "title": "7/12 Land Extract",
      "issuer_key_id": "REV-HAVELI",
      "natural_key_fields": ["village", "gat_no", "hissa"],
      "fields": [
        { "name": "extract_no", "label": "Extract no.", "kind": "text", "pattern": "^[A-Z0-9-]{6,32}$", "example": "DEMO-712-2027-000117" },
        { "name": "village", "label": "Village", "kind": "text", "pattern": "^[A-Z0-9][A-Z0-9 .-]{1,49}$", "example": "BANER" },
        { "name": "gat_no", "label": "Gat no.", "kind": "int", "pattern": "^[0-9]{1,12}$", "example": "117" },
        { "name": "hissa", "label": "Hissa", "kind": "int", "pattern": "^[0-9]{1,12}$", "example": "2" },
        { "name": "area_hectare", "label": "Area (hectare)", "kind": "decimal", "pattern": "^[0-9]{1,4}\\.[0-9]{2}$", "example": "0.40" },
        { "name": "holder_name", "label": "Holder name", "kind": "text", "pattern": "^[A-Z][A-Z ]{2,39}$", "example": "SUNITA R PATIL" },
        { "name": "mutation_no", "label": "Mutation no.", "kind": "text", "pattern": "^M-[0-9]{1,6}$", "example": "M-42" },
        { "name": "mutation_date", "label": "Mutation date", "kind": "date", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", "example": "2026-11-12" }
      ]
    }
  }
}
```

All six types per CONTRACT §2. Enum fields carry `"values": ["SCHOLARSHIP","SCHEME","OTHER"]` instead of `pattern`. `params` is static (derived from the code constant), except `origin` comes from `LOG_ORIGIN`.

### `GET /v1/keys` → 200

```json
{
  "origin": "bharat-log.vercel.app/log",
  "fetched_at": "2027-01-14T06:20:00Z",
  "log_keys": [
    { "key_id": "bharatlog-log-2026", "alg": "ML-DSA-44", "public_key": "<base64 1312 bytes>", "status": "active", "not_before": "2026-12-29", "revoked_at": null }
  ],
  "witness_keys": [
    { "witness_id": "witness-a", "key_id": "witness-a-2026", "alg": "ML-DSA-44", "public_key": "<base64 1312 bytes>", "status": "active", "not_before": "2026-12-29", "revoked_at": null }
  ],
  "issuer_keys": [
    { "key_id": "REV-HAVELI", "record_type": "land_extract_7_12", "display_name": "Talathi / Revenue, Haveli", "alg": "ES256",
      "public_jwk": { "kty": "EC", "crv": "P-256", "x": "<b64url>", "y": "<b64url>" }, "status": "active", "not_before": "2026-12-01", "revoked_at": null }
  ]
}
```

Status values: `active`, `retired`, `revoked` (issuer keys) / `active`, `revoked` (log, witness). Rows come from `log.keys`; private halves never leave `KEYS_JSON`.

---

## 2. Checkpoints, proofs, entries

### `GET /v1/checkpoint[?size=N]` → 200 checkpoint object

Without `size`: latest checkpoint. With `size`: the checkpoint created at exactly that tree size. Shape = CONTRACT §6 (the **assembled** checkpoint: log signature plus every stored witness cosignature for that `tree_size` from `log.witness_cosigs`; witnesses that have not cosigned are absent). `404 CHECKPOINT_NOT_FOUND`.

### `GET /v1/checkpoints?since_size=S&limit=L` → 200

`S` default 0, `L` default 50 (max 200). Returns checkpoints with `tree_size > S`, **ascending** by `tree_size` (oldest first), each fully assembled.

```json
{ "latest_size": 1042, "has_more": false, "checkpoints": [ { "tree_size": 1000, "root_hash": "…", "…": "checkpoint object" } ] }
```

`has_more` is true when more checkpoints exist beyond the page. The app loops with `since_size = last.tree_size` until `has_more` is false.

### `GET /v1/proof/{index}[?tree_size=N]` → 200

Default `tree_size` = latest checkpoint's size. Path is `PATH(index, leaves[0:N])` from CONTRACT §4.3.

```json
{ "index": 1, "tree_size": 4, "root_hash": "23c847…83f7", "leaf": "e5d4cc…570b", "path": ["50b604…69a3", "ff551d…380f"] }
```

Errors: `404 INDEX_OUT_OF_RANGE` (`index < 0` or `index >= tree_size`), `404 CHECKPOINT_NOT_FOUND` (requested `tree_size` is not a checkpoint size), `422 INVALID_INDEX` (non-integer).

### `GET /v1/consistency?from=A&to=B` → 200

Both `A` and `B` must be existing checkpoint `tree_size` values (`1 ≤ A ≤ B`). `A == B` yields an empty path.

```json
{ "from": 3, "to": 4, "root_from": "823c77…0b5f", "root_to": "23c847…83f7", "path": ["50b604…69a3", "ff551d…380f", "632012…d61f"] }
```

Errors: `400 INVALID_RANGE`, `404 CHECKPOINT_NOT_FOUND`.

### `GET /v1/entry/{index}` → 200

```json
{ "index": 1, "leaf": "e5d4cc…570b", "record_type": "land_extract_7_12", "issuer_key_id": "REV-HAVELI",
  "kind": "issue", "logged_at": "2027-01-14T06:10:00Z", "prev_index": null,
  "superseded_by_index": 3, "superseded_by_kind": "correction", "status": "superseded" }
```

- `status`: `revoked` if a later entry has `prev_index = index` and `kind = revocation`; `superseded` if that entry is `correction`; else `current`.
- `superseded_by_*` are `null` when current. `404 INDEX_OUT_OF_RANGE`.
- Contains no fields, salt or PII — metadata only.

### `GET /v1/entries?before=N&limit=L` → 200 (monitor list)

Newest-first list of entry metadata (same object shape as `/v1/entry/{index}`). `before` defaults to the current `tree_size` (so index `< before`), `limit` default 20, max 100. `has_more` is true when older entries exist below the last returned index.

```json
{ "tree_size": 1042, "has_more": true, "entries": [ { "index": 1041, "leaf": "…", "record_type": "income_certificate", "issuer_key_id": "TEH-HAVELI", "kind": "issue", "logged_at": "…", "prev_index": null, "superseded_by_index": null, "superseded_by_kind": null, "status": "current" } ] }
```

`entries` is `[]` when `before <= 0`. Bad `before`/`limit` → `422 INVALID_REQUEST`.

### `GET /v1/status` → 200 (monitor + app sync)

```json
{
  "tree_size": 1042,
  "origin": "bharat-log.vercel.app/log",
  "server_time": "2027-01-14T06:20:00Z",
  "witness_threshold": 1,
  "latest_checkpoint": { "tree_size": 1042, "root_hash": "…", "log_signed_at": "2027-01-14T06:19:58Z",
                         "cosigners": ["witness-a", "witness-b"], "fully_cosigned": true },
  "witnesses": [
    { "witness_id": "witness-a", "key_id": "witness-a-2026", "last_cosigned_size": 1042, "last_cosigned_root": "…",
      "last_cosigned_at": "2027-01-14T06:20:00Z", "lag": 0, "evidence_count": 0 }
  ],
  "alerts": [
    { "kind": "FORK", "witness_id": "witness-a", "evidence_id": 1, "detected_at": "…", "message": "Consistency check failed from tree size 1042 to 1043" }
  ]
}
```

`lag` = `tree_size − last_cosigned_size` (or `tree_size` if never cosigned; `last_*` null). `alerts` = all `witness.evidence` rows, newest first (empty array when none). `fully_cosigned` = every configured witness has cosigned the latest checkpoint.

---

## 3. Witness endpoints

`witness_id` ∈ `witness-a`, `witness-b` (from `KEYS_JSON`). Unknown id → `404 UNKNOWN_WITNESS`.

### `POST /v1/witness/{witness_id}/tick` → 200

No body. Public and idempotent-ish: the witness reads the log's latest checkpoint (inside the same server), runs the rules in [`WITNESS.md`](WITNESS.md), and either cosigns, does nothing, or refuses and records evidence.

```json
{ "witness_id": "witness-a", "action": "cosigned", "tree_size": 1042, "root_hash": "…", "evidence_id": null }
```

`action`: `cosigned` | `noop` (already cosigned this checkpoint) | `refused`. `refused` also fills `evidence_id` and `reason` (`root_mismatch_same_size`, `tree_size_regressed`, `consistency_failed`, `log_sig_invalid`). A refusal is HTTP 200 — the call worked.

### `GET /v1/witness/{witness_id}/latest` → 200

```json
{ "witness_id": "witness-a", "key_id": "witness-a-2026", "cosigned_at": "2027-01-14T06:20:00Z", "checkpoint": { "…": "assembled checkpoint at that size" } }
```

`404 NO_COSIGNATURE_YET` if the witness has never cosigned.

### `GET /v1/witness/{witness_id}/evidence` → 200

```json
{ "witness_id": "witness-a", "evidence": [
  { "evidence_id": 1, "kind": "FORK", "reason": "consistency_failed",
    "message": "Presented checkpoint (size 1043) is not an extension of the cosigned checkpoint (size 1042).",
    "detected_at": "2027-01-14T06:30:00Z",
    "previous": { "tree_size": 1042, "root_hash": "…", "note_body": "…" },
    "presented": { "tree_size": 1043, "root_hash": "…", "note_body": "…", "log_key_id": "bharatlog-log-2026", "log_sig": "<b64>", "log_signed_at": "…" },
    "consistency_path": ["…"] }
] }
```

`evidence` is `[]` when clean. `consistency_path` may be `null` for non-consistency reasons.

---

## 4. `POST /v1/entries` — programmatic submission

Body (the issuer console uses the same logic internally):

```json
{
  "record_type": "land_extract_7_12",
  "issuer_key_id": "REV-HAVELI",
  "issued_at": "2027-01-14",
  "fields": { "extract_no": "DEMO-712-2027-000117", "…": "…" },
  "salt": "<hex 64>",
  "h_doc": "<hex 64>",
  "prev_leaf": "<hex 64; 32 zero bytes for kind=issue>",
  "kind": "issue",
  "link_token": "<hex 64>",
  "issuer_sig": "<base64 64 bytes>"
}
```

**Validation order (first failure wins):**

| # | Check | Error (HTTP) |
|---|---|---|
| 1 | JSON parses, required keys present, types right | `400 INVALID_JSON` / `422 INVALID_REQUEST` |
| 2 | `record_type` known; `issuer_key_id` equals the type's issuer; `fields` has exactly the schema's keys and every value matches its rule; `issued_at` is a valid date not more than 1 day in the future (IST) | `422 INVALID_FIELDS` (`details.errors[]`), `422 UNKNOWN_RECORD_TYPE`, `422 ISSUER_KEY_MISMATCH`, `422 INVALID_ISSUED_AT` |
| 3 | `salt`, `h_doc`, `prev_leaf`, `link_token` are 32-byte hex; `issuer_sig` decodes to 64 bytes; `kind` ∈ `issue`/`correction`/`revocation` | `422 INVALID_REQUEST` |
| 4 | Issuer key exists in registry and is `active` | `422 UNKNOWN_ISSUER_KEY`, `422 ISSUER_KEY_NOT_ACTIVE`, `422 ISSUER_KEY_REVOKED` |
| 5 | Recompute `h_fields` (also requires `fields` == JCS input), `commitment`, `leaf`; verify `issuer_sig` over `commitment` with the issuer public key | `422 INVALID_ISSUER_SIG` |
| 6 | `kind == issue` ⇒ `prev_leaf == 00…00`; else `prev_leaf != 00…00` and an entry with `leaf_hash = prev_leaf` exists | `422 INVALID_PREV_RULE`, `409 UNKNOWN_PREV_LEAF` |
| 7 | Transaction (see below): leaf already exists → **idempotent** 200; `kind == issue` and `link_token` has a live head → `409 DUPLICATE_LIVE_RECORD`; correction/revocation and `link_token`'s live head ≠ `prev_leaf`, or no head / different record type → `409 DUPLICATE_LIVE_RECORD` / `409 LINK_TOKEN_MISMATCH` | as listed |

**Transaction (single Postgres transaction, `pg_advisory_xact_lock` on `log.entries`):**

1. `idx = max(idx)+1` (0 when empty); insert `log.entries` (trigger re-checks the sequence) with `logged_at = now()`.
2. `issue`: insert `log.heads(link_token, record_type, current_idx, current_leaf, version=1)`. `correction`/`revocation`: update `log.heads` set `current_idx`, `current_leaf`, `version += 1`, `updated_at = now()`.
3. Insert newly completed perfect-subtree hashes into `log.nodes`.
4. Create checkpoint at `tree_size = idx+1` (unless `?defer_checkpoint=1` — seed/benchmark only): `note_body`, `log_sig = ML_DSA_44(sk, note_body)`, insert `log.checkpoints`.
5. Commit. Then (outside the transaction) tick each witness in-process: for every action `cosigned`, the witness inserts its cosignature into `witness.cosigs` and returns it so the checkpoint is assembled. A witness failure never fails the submission (response carries whatever cosignatures exist; the console shows "awaiting witness").

**Response `201`** (or `200` when the same `leaf` already existed — same shape, existing index/time):

```json
{
  "index": 1041, "tree_size": 1042, "leaf": "<hex>", "logged_at": "2027-01-14T06:20:00Z",
  "kind": "issue", "prev_index": null,
  "proof": ["<hex>", "…"],
  "checkpoint": { "…": "assembled checkpoint at tree_size" },
  "receipt": { "qr_b64": "<base64>", "qr_len": 747, "receipt_code": "ABCD-EFGH", "record_type": "land_extract_7_12" }
}
```

The receipt QR is built from this response (`proof`, `checkpoint.root_hash`, `checkpoint.tree_size`, the request's `salt`, `h_doc`, `prev_leaf`, `issuer_sig`, `index`, `record_type`).

**Error extra fields:** `DUPLICATE_LIVE_RECORD.details = {"existing_index": N, "existing_leaf": "<hex>", "existing_version": V}`.

---

## 5. Issuer console API (`/issuer-api/*`, header `X-Console-Token`)

The console does not compute crypto in the browser: it posts form values, and the server (acting as the mock department) derives keys, renders PDFs, signs and submits. See [`RECORDS.md`](RECORDS.md) for document content.

### `POST /issuer-api/issue` → 201

Request: `{ "record_type": "income_certificate", "fields": { … }, "issued_at": "2027-01-02" }` (`issued_at` optional; default = today in IST).

Server steps: validate as in §4 rows 1–2 → `salt = os.urandom(32)` → `link_token = HMAC(link_key, …)` (natural key from `fields`) → render **body PDF** (no QR) → `h_doc = SHA-256(body PDF bytes)` → `prev_leaf = 00…00` → compute `commitment`, `leaf` → `issuer_sig = ECDSA(issuer_key, commitment)` → append via the §4 transaction → build receipt QR from the new entry's proof at the checkpoint → render **final PDF** (body + QR + receipt code + logged date) → store `issuer.records` → tick witnesses → respond with the refreshed assembled checkpoint.

Response:

```json
{
  "record_id": "8f0c2e1a-6a0e-4d0e-9a0e-3f5b6c7d8e9f",
  "index": 1041, "tree_size": 1042, "leaf": "<hex>", "logged_at": "2027-01-14T06:20:00Z",
  "issued_at": "2027-01-14", "backfilled": false,
  "receipt": { "qr_b64": "<base64>", "qr_len": 747, "receipt_code": "ABCD-EFGH" },
  "checkpoint": { "tree_size": 1042, "root_hash": "<hex>", "log_signed_at": "…", "cosigners": ["witness-a", "witness-b"], "witnesses": [ { "witness_id": "witness-a", "key_id": "witness-a-2026", "signed_at": "…" } ], "witness_threshold": 1 },
  "pdf_url": "/issuer-api/records/8f0c2e1a-6a0e-4d0e-9a0e-3f5b6c7d8e9f/pdf"
}
```

`backfilled` = `true` when `logged_at` (IST date) is more than 1 day after `issued_at`.
If witnesses have not cosigned yet, `cosigners` is shorter (possibly `[]`); the console shows amber "awaiting witness" and can call `POST /v1/witness/{id}/tick` then refresh.

Errors: everything in §4 plus `422 INVALID_FIELDS` with per-field errors, `409 DUPLICATE_LIVE_RECORD` (include `existing_index`, `existing_record_id` so the console can link to it).

### `GET /issuer-api/records?limit=50&record_type=&status=&q=` → 200

Newest first. `q` matches index, summary, certificate/extract/tender/registration numbers (case-insensitive substring). `status` ∈ `current|superseded|revoked`.

```json
{ "records": [
  { "record_id": "…", "record_type": "land_extract_7_12", "record_type_title": "7/12 Land Extract", "issuer_key_id": "REV-HAVELI",
    "summary": "GAT 117/2, BANER — SUNITA R PATIL", "index": 1041, "kind": "issue",
    "issued_at": "2027-01-14", "logged_at": "2027-01-14T06:20:00Z", "backfilled": false,
    "status": "current", "superseded_by_index": null, "pdf_url": "/issuer-api/records/…/pdf" }
] }
```

`summary` per type: land → `GAT {gat_no}/{hissa}, {village} — {holder_name}`; income/caste/birth → `{certificate_no} — {applicant_name|child_name}`; rti → `{registration_no} — {subject}`; tender → `{tender_no} — {work_name}`.

### `GET /issuer-api/records/{record_id}` → 200

`{ "record": { …list row fields…, "fields": { … }, "leaf": "<hex>", "prev_leaf": "<hex>", "prev_index": null, "qr_b64": "…", "receipt_code": "…", "tree_size": 1042 }, "chain": [ { "record_id": "…", "index": 1041, "kind": "issue", "issued_at": "…", "logged_at": "…", "status": "superseded" }, { "record_id": "…", "index": 1045, "kind": "correction", "…": "…", "status": "current" } ] }`

`chain` is oldest → newest for that link (same `link_token`). `404 RECORD_NOT_FOUND`.

### `GET /issuer-api/records/{record_id}/pdf` → 200 `application/pdf`

Final PDF bytes. `Content-Disposition: inline; filename="bharatlog-{record_type}-{index}.pdf"`; `?download=1` switches to `attachment`. `404 RECORD_NOT_FOUND`.

### `POST /issuer-api/records/{record_id}/correct` → 201

Request: `{ "kind": "correction", "fields": { …full field set… } }` or `{ "kind": "revocation" }`.

- `record_id` must be the **current** entry of its chain, else `409 RECORD_NOT_CURRENT` (include `current_record_id`).
- Natural-key fields must be unchanged (`422 NATURAL_KEY_IMMUTABLE`, `details.fields`); other fields may change. For `revocation`, the server copies the predecessor's fields and renders the revocation document.
- `issued_at` defaults to today IST (or `"issued_at"` in body). `prev_leaf` = predecessor leaf, `prev_index` = predecessor index, same `link_token`, `kind` as given.
- Response: same shape as `/issuer-api/issue` plus `"supersedes_index": 1041`. Predecessor's `superseded_by` is set; its status becomes `superseded` or `revoked`.

---

## 6. Error code index

| Code | HTTP | Where |
|---|---|---|
| `CONSOLE_TOKEN_INVALID` | 401 | `/issuer-api/*` |
| `INVALID_JSON` / `INVALID_REQUEST` | 400 / 422 | all writes |
| `UNKNOWN_RECORD_TYPE`, `ISSUER_KEY_MISMATCH`, `INVALID_FIELDS`, `INVALID_ISSUED_AT`, `INVALID_PREV_RULE`, `NATURAL_KEY_IMMUTABLE` | 422 | entries / console |
| `UNKNOWN_ISSUER_KEY`, `ISSUER_KEY_NOT_ACTIVE`, `ISSUER_KEY_REVOKED`, `INVALID_ISSUER_SIG` | 422 | entries |
| `DUPLICATE_LIVE_RECORD`, `UNKNOWN_PREV_LEAF`, `LINK_TOKEN_MISMATCH`, `RECORD_NOT_CURRENT` | 409 | entries / console |
| `RECORD_NOT_FOUND`, `INDEX_OUT_OF_RANGE`, `CHECKPOINT_NOT_FOUND`, `UNKNOWN_WITNESS`, `NO_COSIGNATURE_YET`, `NOT_FOUND` | 404 | reads |
| `INVALID_INDEX`, `INVALID_RANGE` | 422 / 400 | proofs, consistency |
| `DB_UNAVAILABLE`, `INTERNAL` | 503 / 500 | anywhere |

`INTERNAL` messages never include SQL, stack traces or secrets.

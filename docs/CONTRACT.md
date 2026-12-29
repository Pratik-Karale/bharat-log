# Bharat Log — Shared Contract v1

> **Status:** FROZEN v1 · 2026-12-29 · normative for P1 (server), P2 (verifier), P3 (hosting)
> **Test vectors:** [`docs/fixtures/v1/fixtures.json`](fixtures/v1/fixtures.json) — if code and fixtures disagree, code is wrong.
> **Change rule:** never edit silently. A change is a commit titled `contract: <what changed>`, regenerates fixtures, and bumps `contract` to `bharatlog/v2` if any byte on the wire changes.

This file is the single source of truth for everything that crosses a module boundary: canonical field schemas, hashes, signatures, QR bytes, verdicts, and API shapes. Module-internal details live in `docs/server/` and `docs/verifier/`.

---

## 0. Read this first — the whole idea in plain words

**The problem.** A citizen holds a paper certificate issued by a government office. Later the office's database says something different — a value was edited, the record was deleted, or a new record was backdated. The paper cannot be checked against that database, because whoever controls the database controls the answer.

**The idea.** Every record gets a fingerprint the moment it is issued. Fingerprints are collected into a public, append-only list — the **log** — that anyone can read but nobody can rewrite without being caught. The printed record carries a small QR code that lets an app check the fingerprint against the log, even offline.

**How the pieces fit (each is specified later in this file):**

1. **Commitment (a fingerprint).** Hash the canonical fields, the document's bytes, the issue date, the issuer key id, a random salt, and — for corrections — the leaf being replaced. Changing any one of these gives a different 32-byte value. The raw fields never enter the log, only this fingerprint (privacy by design). → §4.2
2. **Leaf, Merkle tree, root.** Each commitment becomes a leaf: `SHA-256(0x00 ‖ commitment)`. Leaves are folded pairwise with `SHA-256(0x01 ‖ left ‖ right)` until a single 32-byte **root** remains. Changing any leaf changes the root. A short list of sibling hashes — an **inclusion proof** — lets anyone re-fold one leaf all the way up to the root. → §4.3
3. **Checkpoint.** For a given tree size, the log signs three lines (`origin`, `tree_size`, `root`) with a post-quantum signature algorithm, ML-DSA-44. Two independent **witnesses** check that the new tree only grew from the last tree they saw (using a **consistency proof**), then cosign the same three lines. A witness that sees a different history refuses and publishes the proof of refusal. → §4.3, §5, §6
4. **Receipt (QR code).** The record carries a binary receipt: index, tree size, inclusion proof, root, salt, document hash, previous leaf, and the issuer's own signature (ECDSA P-256). It fits in one QR code (747 bytes with 17 siblings). It carries no field values, so a QR peeled off another paper does not verify. → §7
5. **Verification on the device.** The app reads the QR, the user types the values printed in the record's Verification Block, and the app recomputes fingerprint → leaf → root, checks it against the receipt, verifies the issuer signature, and checks a signed checkpoint saved in the app's cache. When online it additionally asks the log to prove that its newer tree still contains that leaf and grew consistently. Every check happens on the phone; the server never returns a verdict. → §8, `docs/verifier/VERIFY.md`
6. **Corrections and revocations** are new leaves that point at the old leaf. Nothing is edited. Old copies stay `VERIFIED`, with a "superseded" or "revoked" banner. → §3, §8

Unfamiliar words are defined in [`GLOSSARY.md`](GLOSSARY.md) (records vocabulary plus a one-line decoder for technical terms). You do not need to understand every algorithm to follow the specs: the test vectors in `docs/fixtures/v1/` decide what "correct" means.

**Map of the rest:** §1 conventions · §2 the six record types and their fields · §3 duplicate/correction linking · §4 hashing and Merkle proofs · §5 signatures and keys · §6 checkpoint format · §7 QR byte layout · §8 verdict table (the heart of the system) · §9 API surface · §10 honest trust model · §11 fixtures.

---

## 1. Conventions

| Thing | Rule |
|---|---|
| Contract id | `bharatlog/v1` (the `v` inside the commitment preimage is `bharatlog:v1`) |
| Hashes in JSON | lowercase hex, 64 chars, no `0x` |
| Binary hash values | SHA-256, 32 bytes |
| Signatures in JSON | standard base64 with padding |
| Public keys in JSON | ML-DSA-44: standard base64 (1312 bytes) · ES256: JWK (`kty:EC, crv:P-256, x, y`, base64url no padding) |
| Dates | `issued_at`: `YYYY-MM-DD` (IST calendar date as printed). `logged_at`, `signed_at`, `detected_at`, `server_time`: UTC `YYYY-MM-DDTHH:MM:SSZ` |
| Leaf index | 0-based (`index = 0` is the first entry) |
| Tree size | number of leaves; a tree of size `S` has indices `0 … S-1` |
| Timeouts / misc | none in this file unless stated |
| Language | all canonical field values and all API keys are ASCII |

---

## 2. Record types and canonical fields

Six record types, six issuer keys. `record_type`, `issuer_key_id`, `code` and the field list are **normative**. The `fields` object sent to the API must contain **exactly** these keys, all string values, each matching its rule.

Kinds of field rule:

| kind | rule |
|---|---|
| `text` | pattern given in the table |
| `int` | `^[0-9]{1,12}$` |
| `decimal` | `^[0-9]{1,4}\.[0-9]{2}$` |
| `date` | `^[0-9]{4}-[0-9]{2}-[0-9]{2}$` (a real calendar date) |
| `enum` | one of the listed values, exact |

Reusable patterns (in addition to the rules above):
`ID = ^[A-Z0-9-]{6,32}$` · `NAME = ^[A-Z][A-Z ]{2,39}$` (uppercase letters and single spaces, no punctuation) · `TEXT = ^[A-Z0-9][A-Z0-9 .-]{1,49}$` · `YEAR = ^[0-9]{4}-[0-9]{2}$` · `MUT = ^M-[0-9]{1,6}$`

### 2.1 `income_certificate` — code 1 — issuer `TEH-HAVELI` — "Income Certificate"

| field | label | kind | rule | example |
|---|---|---|---|---|
| `certificate_no` | Certificate no. | text | `ID` | `DEMO-INC-2026-004213` |
| `application_no` | Application no. | text | `ID` | `DEMO-SRN-884210` |
| `applicant_name` | Applicant name | text | `NAME` | `RAMESH K JADHAV` |
| `annual_income_inr` | Annual income (INR) | int | `int` | `120000` |
| `financial_year` | Financial year | text | `YEAR` | `2026-27` |
| `purpose` | Purpose | enum | `SCHOLARSHIP`, `SCHEME`, `OTHER` | `SCHOLARSHIP` |

### 2.2 `caste_certificate` — code 2 — issuer `SDO-HAVELI` — "Caste Certificate"

| field | label | kind | rule | example |
|---|---|---|---|---|
| `certificate_no` | Certificate no. | text | `ID` | `DEMO-CAS-2026-001187` |
| `application_no` | Application no. | text | `ID` | `DEMO-SRN-771204` |
| `applicant_name` | Applicant name | text | `NAME` | `ANITA S KALE` |
| `category` | Category | enum | `SC`, `ST`, `OBC`, `VJNT`, `SEBC` | `OBC` |
| `purpose` | Purpose | enum | `EDUCATION`, `EMPLOYMENT`, `OTHER` | `EDUCATION` |

### 2.3 `birth_certificate` — code 3 — issuer `PMC-BIRTH` — "Birth Certificate"

| field | label | kind | rule | example |
|---|---|---|---|---|
| `certificate_no` | Certificate no. | text | `ID` | `DEMO-BRT-2026-000981` |
| `registration_no` | Registration no. | text | `ID` | `DEMO-REG-2026-04417` |
| `child_name` | Child name | text | `NAME` | `AARAV R DESHMUKH` |
| `date_of_birth` | Date of birth | date | `date` | `2024-08-14` |
| `sex` | Sex | enum | `M`, `F` | `M` |
| `place_of_birth` | Place of birth | text | `TEXT` | `PUNE` |

### 2.4 `land_extract_7_12` — code 4 — issuer `REV-HAVELI` — "7/12 Land Extract"

| field | label | kind | rule | example |
|---|---|---|---|---|
| `extract_no` | Extract no. | text | `ID` | `DEMO-712-2027-000117` |
| `village` | Village | text | `TEXT` | `BANER` |
| `gat_no` | Gat no. | int | `int` | `117` |
| `hissa` | Hissa | int | `int` | `2` |
| `area_hectare` | Area (hectare) | decimal | `decimal` | `0.40` |
| `holder_name` | Holder name | text | `NAME` | `SUNITA R PATIL` |
| `mutation_no` | Mutation no. | text | `MUT` | `M-42` |
| `mutation_date` | Mutation date | date | `date` | `2026-11-12` |

### 2.5 `rti_reply` — code 5 — issuer `PWD-CPIO` — "RTI Reply"

| field | label | kind | rule | example |
|---|---|---|---|---|
| `registration_no` | Registration no. | text | `ID` | `DEMO-RTI-2026-00417` |
| `public_authority` | Public authority | text | `TEXT` | `PWD PUNE` |
| `cpio_designation` | CPIO designation | text | `TEXT` | `DESK OFFICER` |
| `reply_date` | Reply date | date | `date` | `2026-12-20` |
| `pages` | Pages | int | `int` | `2` |
| `sections_invoked` | Sections invoked | enum | `NONE`, `8(1)(A)`, `8(1)(D)`, `8(1)(J)`, `10(1)` | `NONE` |
| `subject` | Subject | text | `TEXT` | `ROAD REPAIRS 2025-26` |

### 2.6 `tender_award` — code 6 — issuer `IRD-TENDER` — "Tender Award"

| field | label | kind | rule | example |
|---|---|---|---|---|
| `tender_no` | Tender no. | text | `ID` | `DEMO-TND-2026-0031` |
| `work_name` | Work name | text | `TEXT` | `CANAL LINING KM 12-15` |
| `awardee` | Awardee | text | `NAME` | `SAHYADRI INFRA PVT LTD` |
| `award_value_inr` | Award value (INR) | int | `int` | `4820000` |
| `award_date` | Award date | date | `date` | `2026-12-18` |
| `authority` | Authority | text | `TEXT` | `IRRIGATION DEPT PUNE` |

> A value that fails its rule is **not** cleaned up or normalised by the server or the app. The document's Verification Block prints canonical values verbatim; the user copies them verbatim. Only outer whitespace is trimmed.

---

## 3. Natural keys and link tokens

Used to stop duplicate live records and to link corrections. The natural key is the identity of the thing being issued, not the version.

| record_type | natural key (joined by `\|`) | locked on correction |
|---|---|---|
| `income_certificate` | `certificate_no` | yes |
| `caste_certificate` | `certificate_no` | yes |
| `birth_certificate` | `certificate_no` | yes |
| `land_extract_7_12` | `village\|gat_no\|hissa` | yes |
| `rti_reply` | `registration_no` | yes |
| `tender_award` | `tender_no` | yes |

```
link_token = HMAC-SHA256(link_key , utf8( record_type + "|" + natural_key ))   # 32 bytes, hex in JSON
```

- `link_key` is a 32-byte secret per issuer (generated with the issuer key, lives in `KEYS_JSON`, never published, never stored in `log.*`).
- The log stores only `link_token` (opaque). Corrections/revocations reuse the predecessor's `link_token`.

---

## 4. Hashing

### 4.1 JSON canonicalisation (JCS)

JCS (JSON Canonicalization Scheme, **RFC 8785**) is how JSON is written so that the same data always produces the same bytes. We use the ASCII-only subset:

- object keys sorted lexicographically by code point (all keys/values are ASCII, so byte order = code-point order);
- no whitespace between tokens; separators `,` and `:`;
- strings escaped only where JSON requires it (none of our patterns contain `"` or `\`).

Reference: `json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=True)` in Python; `JSON.stringify` over a key-sorted object in JavaScript. Implementations must be validated against the fixtures.

### 4.2 Fingerprints

```
h_fields    = SHA-256( utf8( JCS(fields) ) )

preimage    = JCS({
                "v":             "bharatlog:v1",
                "record_type":   record_type,
                "issuer_key_id": issuer_key_id,
                "issued_at":     issued_at,
                "h_doc":         hex(h_doc),
                "h_fields":      hex(h_fields),
                "prev_leaf":     hex(prev_leaf),
                "salt":          hex(salt)
              })
commitment  = SHA-256( utf8(preimage) )

leaf        = SHA-256( 0x00 || commitment )
node(L,R)   = SHA-256( 0x01 || L || R )
```

| input | meaning | size |
|---|---|---|
| `record_type` | one of the six keys in §2 | ASCII |
| `issuer_key_id` | the issuer key bound to that record type | ASCII |
| `issued_at` | date printed in the Verification Block | `YYYY-MM-DD` |
| `h_doc` | SHA-256 of the **body PDF** (the document before the QR image is overlaid; see `docs/server/RECORDS.md`) | 32 B |
| `h_fields` | SHA-256 of canonical fields | 32 B |
| `prev_leaf` | leaf hash of the entry this one supersedes/revokes; `00…00` (32 zero bytes) for a first version | 32 B |
| `salt` | random 32 bytes per entry; given to the citizen (in the QR) and never stored in `log.*` | 32 B |

### 4.3 Merkle tree (RFC 6962)

We use the Merkle-tree rules from **RFC 6962** (the public standard behind Certificate Transparency: how browsers check that every HTTPS certificate is on public record). A *Merkle tree* folds leaves pairwise into one root hash; an *inclusion proof* lets you redo the fold for one leaf from a few sibling hashes; a *consistency proof* shows a newer tree is an extension of an older one.

Empty tree root = `SHA-256("")`. Otherwise `MTH(leaves)`:

```
MTH([])      = SHA-256("")
MTH([d0])    = d0                          # already a leaf hash = SHA-256(0x00||commitment)
MTH(D[0:n])  = node( MTH(D[0:k]), MTH(D[k:n]) )   where k = largest power of two < n
```

**Inclusion proof** `PATH(m, D[0:n])` (RFC 6962 §2.1.1), leaf level first:

```
PATH(m, D[0:1]) = []
k = largest power of two < n
m <  k : PATH(m, D[0:k]) + [ MTH(D[k:n]) ]
m >= k : PATH(m-k, D[k:n]) + [ MTH(D[0:k]) ]
```

**Verification** (normative, matches fixtures; boolean):

```
verify_inclusion(leaf, index, tree_size, path, root):
    if index >= tree_size: return false
    fn = index; sn = tree_size - 1; r = leaf
    for p in path:
        if fn == sn or (fn & 1) == 1:
            r = node(p, r)
            while fn != 0 and (fn & 1) == 0:
                fn >>= 1; sn >>= 1
        else:
            r = node(r, p)
        fn >>= 1; sn >>= 1
    return sn == 0 and r == root
```

**Consistency proof** `PROOF(m, D[0:n])` = `SUBPROOF(m, D[0:n], true)` (RFC 6962 §2.1.2):

```
SUBPROOF(m, D[0:m], true)  = []
SUBPROOF(m, D[0:m], false) = [ MTH(D[0:m]) ]
m < n: k = largest power of two < n
    m <= k : SUBPROOF(m, D[0:k], b)      + [ MTH(D[k:n]) ]
    m >  k : SUBPROOF(m-k, D[k:n], false)+ [ MTH(D[0:k]) ]
```

**Consistency verification** (`root1` is the older checkpoint, `root2` newer; `first < second` unless equal):

```
verify_consistency(first, second, proof, root1, root2):
    if first == 0 or first > second: return false
    if first == second: return proof == [] and root1 == root2
    fn = first - 1; sn = second - 1
    if first is a power of two:  r = root1;      path = proof
    else:                        r = proof[0];   path = proof[1:]
    for c in path:
        if sn == 0: return false
        if (fn & 1) == 1 or fn == sn:
            r = node(c, r)
            while fn != 0 and (fn & 1) == 0:
                fn >>= 1; sn >>= 1
        else:
            r = node(r, c)
        fn >>= 1; sn >>= 1
    return sn == 0 and r == root2
```

### 4.4 Receipt code (display only)

`receipt_code` = first 5 bytes of the leaf, as 8 Crockford base32 characters (`0123456789ABCDEFGHJKMNPQRSTVWXYZ`, most significant bits first), shown as `XXXX-XXXX`. It lets a human match paper to app; it is **not** a cryptographic check.

---

## 5. Signatures and keys

| role | algorithm | what is signed | signature encoding | key id |
|---|---|---|---|---|
| issuer | ECDSA P-256 / SHA-256 | the 32-byte `commitment` (message) | raw `r‖s`, 64 bytes (WebCrypto format) | issuer key id, e.g. `TEH-HAVELI` |
| log | ML-DSA-44 (FIPS 204, pure, empty context) | `utf8(note_body)` | 2420 bytes | `bharatlog-log-2026` |
| witness | ML-DSA-44 (FIPS 204, pure, empty context) | `utf8(note_body)` | 2420 bytes | `witness-a-2026`, `witness-b-2026` |

- **Reading the table:** *ECDSA P-256* (called **ES256** in web standards) is the ordinary elliptic-curve signature used by TLS and passports; an ECDSA signature is two numbers, `r` and `s`, and "raw `r‖s`" means those two 32-byte numbers written back-to-back (64 bytes) instead of wrapped in a DER structure. *ML-DSA-44* is a **post-quantum** signature (believed safe even against future quantum computers), standardised by NIST as **FIPS 204**; "pure, empty context" means the message is signed directly, with no pre-hashing and no extra context string.
- **Issuer signature** is verified by the server at ingestion and by the verifier PWA offline (`issuer_sig` travels in the QR). It is **not** re-hashed; it signs the 32-byte commitment directly (`crypto.subtle.sign({name:"ECDSA", hash:"SHA-256"}, key, commitment)` / Python `ec.ECDSA(hashes.SHA256())`, then convert DER ↔ raw `r‖s`).
- **Library APIs (verified cross-compatible against fixtures):**
  - Python `dilithium-py`: `pk, sk = ML_DSA_44.keygen()`; `sig = ML_DSA_44.sign(sk, msg)`; `ML_DSA_44.verify(pk, msg, sig)`.
  - JS `@noble/post-quantum` 0.8.x: `import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'`; `ml_dsa44.verify(sig, msg, publicKey)`; `ml_dsa44.sign(msg, secretKey)` — **signature first in verify, message first in sign**.
- Key registry status: `active` (may sign), `retired` (no new signatures; old ones still valid), `revoked` (see verdict rule §7).
- `KEYS_JSON` (env var, single line) is the only place private keys exist in the prototype. Shape = `docs/fixtures/v1/TEST-KEYS-ONLY.json` (`log`, `witnesses[]`, `issuers[]` with `public_key`/`secret_key` or `public_jwk`/`private_jwk`/`link_key`).

---

## 6. Checkpoint format

A checkpoint is just three lines of text, signed twice (once by the log, once by each witness). The format follows the C2SP *tlog-checkpoint* specification — C2SP is a public community that writes shared formats for transparency logs, so we reuse its simple "note" signing format instead of inventing one:

```
<origin>\n
<tree_size>\n
<base64(root_hash)>\n
```

- `origin` = `LOG_ORIGIN` env, default `bharat-log.vercel.app/log` (schema-less `host/path`; it identifies the log and must never change once a checkpoint exists).
- The **log signature** and every **witness cosignature** sign the same `note_body` bytes independently.
- Wire object (`checkpoint`):

```json
{
  "origin": "bharat-log.vercel.app/log",
  "tree_size": 3,
  "root_hash": "823c77…0b5f",
  "note_body": "bharat-log.vercel.app/log\n3\ngjx3KFLZ…18=\n",
  "log_signed_at": "2027-01-14T06:15:00Z",
  "log_key_id": "bharatlog-log-2026",
  "log_sig": "<base64 2420 bytes>",
  "witnesses": [
    { "witness_id": "witness-a", "key_id": "witness-a-2026", "signed_at": "2027-01-14T06:15:02Z", "sig": "<base64 2420 bytes>" }
  ]
}
```

- `log_signed_at` and `signed_at` are **claimed clocks** of the log and witness. The witness `signed_at` is the closest thing to an attested time ("seen no later than"). Display them as such.
- A checkpoint is **valid for the verifier** when: `log_sig` verifies under the cached log key for `log_key_id`, `root_hash` re-encodes to line 3 of `note_body`, and at least `witness_threshold` distinct witness signatures verify under cached witness keys. `witness_threshold = 1` (both witnesses are expected; the UI reports `n of 2`).
- **No timestamp is inside the signed body** (by design, C2SP). Never claim the signature proves the time; it proves the size/root statement, and witnesses attest when they saw it.

---

## 7. Receipt (QR) — binary format

One QR, **byte mode** (the payload is raw bytes, not text), error correction **level M** preferred (Q — a higher level — is allowed), quiet zone 4 modules (the blank margin around the code), printed ≥ 30 mm wide. All integers are big-endian (most significant byte first). `path_len` is the number of sibling hashes in the inclusion proof (17 at a tree size around 100,000).

| offset | size | field |
|---|---|---|
| 0 | 1 | `version` = `0x01` |
| 1 | 1 | `record_type` code (1–6, §2) — a UI hint only; the typed record type is what gets hashed |
| 2 | 4 | `index` (uint32) |
| 6 | 4 | `tree_size` (uint32) |
| 10 | 1 | `path_len` (0–32) |
| 11 | 32 × `path_len` | sibling hashes, leaf level first (`PATH` order) |
| 11 + 32·L | 32 | `root_hash` |
| … | 32 | `salt` |
| … | 32 | `h_doc` |
| … | 32 | `prev_leaf` |
| … | 64 | `issuer_sig` (`r‖s`) |

Total length = `203 + 32 × path_len` bytes (17 siblings → **747 bytes**; 20 → 843 bytes). The QR carries **no** field values, no leaf hash, no signature of the log, and no checkpoint signature — the checkpoint (with log + witness signatures) comes from the app's cache.

**What the QR deliberately does not carry:** the record's fields, type, issuer id, or issue date. Those are typed from the paper (`record_type`, `issuer_key_id`, `issued_at`, `fields`). That is what defeats a QR peeled off one document and stuck on another.

A QR that parses with a different `path_len` than its byte length allows, wrong `version`, or trailing bytes is **unreadable** (input error, not a verdict).

---

## 8. Verdicts

Evaluated in order; first match wins. `verdicts` are what the verifier PWA returns; the API never returns a verdict for a paper.

| # | Condition | Verdict |
|---|---|---|
| 1 | No cached keys at all (the app has never synced) | `STALE_CHECKPOINT` |
| 2 | Recomputed root (from typed values + receipt path) ≠ `receipt.root_hash`, **or** `issuer_sig` does not verify under the cached issuer key for the typed `issuer_key_id`, **or** that issuer key is unknown | `ALTERED` |
| 3 | Issuer key status is `revoked` and `issued_at` (date) is after `revoked_at` (UTC date) | `ISSUER_KEY_REVOKED` |
| 4 | No cached checkpoint with `tree_size == receipt.tree_size`, **or** that checkpoint's log signature fails, **or** it has fewer than `witness_threshold` valid witness signatures | `STALE_CHECKPOINT` |
| 5 | Cached checkpoint's `root_hash` ≠ `receipt.root_hash`, **or** (online) consistency from the receipt's checkpoint to the log's latest checkpoint fails | `FORK_DETECTED` |
| 6 | (online only) `index ≥ latest tree_size`, or the current inclusion proof for `index` at the latest tree size fails, or the log's entry leaf at `index` ≠ recomputed leaf | `NOT_IN_LOG` |
| 7 | Otherwise | `VERIFIED` |

Notes:

- Row 1 exists because an app with no keys cannot even check the issuer signature; it must ask for a sync, not accuse the paper. Once keys are cached, row 2 runs offline without needing any checkpoint.
- **Offline** runs rows 1–5 on cached data; row 6 is skipped. **Online** adds row 5 (consistency) and row 6.
- **Lifecycle banner** (does not change the verdict): from `GET /v1/entry/{index}` when online (or cached): `status: superseded` → show "Superseded by entry #N (correction)"; `status: revoked` → show "Revoked by entry #N (revocation)" prominently, red. A revoked certificate is still a genuine logged record — the verdict stays `VERIFIED`, the banner says it is revoked.
- **Backfill banner:** if `logged_at` date (IST) is more than 1 day after `issued_at`, show "Backfilled: issued on X, logged on Y — unchanged since Y, not since X."
- `DUPLICATE_LIVE_RECORD` is a **submission error** (HTTP 409), never a verifier verdict.
- The verifier recomputes everything locally. It never accepts a server-supplied verdict.

---

## 9. HTTP API

Base = same origin. All JSON UTF-8, `Content-Type: application/json`. Full request/response details, validation order and error codes: [`docs/server/API.md`](server/API.md).

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/healthz` | — | liveness + tree size |
| GET | `/v1/params` | — | contract id, origin, record-type schemas, verdict list, `witness_threshold` |
| GET | `/v1/keys` | — | log, witness and issuer public keys + statuses |
| GET | `/v1/checkpoint?size=N` | — | latest (or historical) checkpoint with signatures |
| GET | `/v1/checkpoints?since_size=S&limit=L` | — | checkpoints with `tree_size > S`, ascending, for sync |
| GET | `/v1/proof/{index}?tree_size=N` | — | inclusion proof at latest (or given) checkpoint |
| GET | `/v1/consistency?from=A&to=B` | — | consistency proof between two checkpoint sizes |
| GET | `/v1/entry/{index}` | — | public metadata + lifecycle status of one entry |
| GET | `/v1/entries?before=&limit=` | — | newest-first metadata list for the monitor (no fields, no PII) |
| GET | `/v1/status` | — | monitor summary: head, witnesses, alerts |
| POST | `/v1/witness/{witness_id}/tick` | — | make a witness check + cosign/refuse now |
| GET | `/v1/witness/{witness_id}/latest` | — | the witness's last cosigned checkpoint |
| GET | `/v1/witness/{witness_id}/evidence` | — | witness refusal evidence |
| POST | `/v1/entries` | issuer signature in body | submit a record (programmatic contract) |
| POST | `/issuer-api/issue` | `X-Console-Token` | console: render PDF, log it, return receipt + PDF |
| GET | `/issuer-api/records` | `X-Console-Token` | console: list issued records |
| GET | `/issuer-api/records/{record_id}` | `X-Console-Token` | console: record detail + version chain |
| GET | `/issuer-api/records/{record_id}/pdf` | `X-Console-Token` | console: final PDF (with QR) |
| POST | `/issuer-api/records/{record_id}/correct` | `X-Console-Token` | console: correction / revocation |

Error envelope (all non-2xx):

```json
{ "error": { "code": "DUPLICATE_LIVE_RECORD", "message": "human sentence", "details": {} } }
```

---

## 10. Trust roles in this prototype (be honest about it)

| Role | Production | This prototype |
|---|---|---|
| Issuer keys | Department HSM / DSC / eSign | Generated in `KEYS_JSON`, used by the server-side console ("mock department") |
| Log key | Log operator KMS | Generated in `KEYS_JSON` |
| Witnesses | Independent organisations, own infrastructure | Two witness modules with separate keys and separate tables (`witness.*`), ticked by the app; same deployment |
| Storage | Log DB, private issuer DB, witness DB physically separate | One Supabase Postgres project, three schemas, separate access paths in code |
| Gate (omission) | Registrar / scheme / RTI portal demands a receipt | Described, not enforced (out of prototype scope) |

The cryptography and wire formats are real; the organisational separation is simulated. Say so when asked.

---

## 11. Fixtures

`docs/fixtures/v1/fixtures.json` (public vectors) and `TEST-KEYS-ONLY.json` (fixture keys, **never deploy**). See [`docs/fixtures/README.md`](fixtures/README.md). A 4-leaf tree with checkpoints at size 3 and 4, inclusion proofs, consistency proof, two signed receipts, all six record samples.

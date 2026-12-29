# Glossary

Plain-language definitions. Use these words in UI copy, docs and commit messages.

## Records

**Record** — the thing a department issues: a certificate, a land extract, an RTI reply, a tender award. The unit the citizen holds and the system protects.
_Avoid_: document, file (when you mean the record), asset.

**Verification Block** — the fixed table printed at the bottom of every synthetic record. Its values are the canonical field values verbatim. The citizen copies these into the verifier; nothing else on the paper is hashed.
_Avoid_: QR block, footer, metadata box.

**Canonical fields** — the exact `fields` object for a record type (`docs/CONTRACT.md` §2): fixed keys, fixed spellings, ASCII uppercase, dates as `YYYY-MM-DD`. Both the issuer and the verifier hash exactly these bytes.
_Avoid_: metadata, payload, data.

**Commitment** — a short value derived from one record such that changing anything changes the value. Also called a fingerprint. The public log never contains the record itself, only its commitment's hash chain.
_Avoid_: hash (in user-facing text), digest.

**Salt** — 32 random bytes mixed into a commitment so two identical records get different fingerprints and the log cannot be dictionary-attacked. It travels in the QR with the citizen, never in `log.*`.

**Leaf** — one entry in the log: the hash `SHA-256(0x00 || commitment)`. A leaf is all the log stores about a record, plus type/issuer/time metadata.
_Avoid_: block, transaction.

**Body PDF / final PDF** — the body PDF is the rendered record with fields and Verification Block but no QR; `h_doc` is the SHA-256 of its bytes. The final PDF has the QR and receipt code overlaid and is what gets printed. `h_doc` is never the hash of the final PDF.

**Correction** — a new leaf linked to the one it replaces (`prev_leaf`, `prev_index`, `kind: correction`). The old leaf is never edited. **Revocation** is the same shape with `kind: revocation`.
_Avoid_: update, edit, amendment.

**Superseded / revoked / current** — lifecycle status of an entry: `current` (head of its chain), `superseded` (a correction exists), `revoked` (a revocation exists). Derived from later entries; never stored by mutating history.

**Backfill** — logging an existing record today that was issued earlier. Allowed, and labelled: the log proves "unchanged since it was logged", not "unchanged since it was issued".

**Duplicate live record** — a second `issue` entry for the same natural key while the first is still current. Rejected with `DUPLICATE_LIVE_RECORD`; the legitimate path is a correction or revocation.

## Proofs

**Merkle tree** — folding leaves pairwise (`node = SHA-256(0x01 || L || R)`) into one hash, the root. Any leaf can be proven present with a short path.
_Avoid_: hash tree, blockchain.

**Inclusion proof** — the list of sibling hashes (`path`) that, folded with a leaf, reaches a root. It is what the QR carries.
_Avoid_: Merkle proof, membership proof.

**Checkpoint** — a signed statement: `<origin>`, `<tree_size>`, `<root>`. The log signs it with ML-DSA-44; each witness cosigns the same three lines. Signing once covers every record in the tree.
_Avoid_: tree head, block header.

**Consistency proof** — evidence that an older checkpoint is a prefix of a newer one. Used by witnesses, the monitor, and the app when it syncs.
_Avoid_: append-only proof.

**Receipt / QR** — the binary payload (`docs/CONTRACT.md` §7) printed on the record: index, tree size, path, root, salt, `h_doc`, `prev_leaf`, issuer signature. 747 bytes at 17 siblings. It contains no field values and no log signature.

**Receipt code** — 8-character display-only code from the leaf (`XXXX-XXXX`) to match paper to screen.

**Witness** — an independent runtime with its own key and its own state. It stores the last checkpoint it cosigned and cosigns a new one only if it is larger and consistent; otherwise it refuses and records **evidence**.
_Avoid_: auditor, node, oracle.

**Monitor** — the public page and `/v1/status` view of checkpoints, witness states and evidence. It reports; witnesses refuse.

**Split view / fork** — the log showing two conflicting histories (two roots for the same size, or a failed consistency proof). Detected by witnesses and by the app's sync; verdict `FORK_DETECTED`.

**Tamper-evident** — changes are detectable after the fact. Never say tamper-proof, immutable, or 100% secure.
_Avoid_: tamper-proof, tamper-resistant.

## Verification

**Verdict** — the verifier's output: `VERIFIED`, `ALTERED`, `NOT_IN_LOG`, `STALE_CHECKPOINT`, `FORK_DETECTED`, `ISSUER_KEY_REVOKED` (`CONTRACT.md` §8). It is always computed on the device, never fetched from the server.

**Stale checkpoint** — the app has no usable signed checkpoint for the receipt's tree size (or has never synced). Fix: sync, re-verify.

**Omission** — a record the department issued but never logged. Cryptography cannot see it; only a gate (someone refusing to accept an unlogged record) and count reconciliation can.

**Evidence JSON** — the downloadable record of one verification: typed inputs, derived hashes, checkpoint, checks, verdict. No secrets.

**1 lakh** — 100,000 (Indian numbering: 1,00,000). "1 lakh records" is the scale in the problem statement.

## Technical terms decoder (for builders)

One-line reminders for anyone reading the specs who is not a cryptographer or ops engineer. Follow the links for the full rules.

**Hashing and encodings**

- **Hash / SHA-256** — a one-way fingerprint function: any input gives a fixed 32-byte (256-bit) output; changing one bit changes the output completely, and you cannot work backwards. "Hash" in this repo always means SHA-256 unless stated.
- **Hex** — writing bytes as two characters each from `0-9a-f`. Hashes in JSON are 64 hex characters.
- **Base64 / base64url** — writing arbitrary bytes as text using `A–Z a–z 0–9 + /` (base64, padded with `=`) or `- _` (base64url, no padding, used inside JWKs).
- **HMAC** — a hash computed with a secret key (`HMAC-SHA256(key, message)`), so only key holders can reproduce it. We use it for `link_token` (`CONTRACT.md` §3).
- **JCS** — JSON Canonicalization Scheme (RFC 8785): one deterministic way to write a JSON object so both sides hash identical bytes (`CONTRACT.md` §4.1).
- **Crockford base32** — a human-friendly alphabet (`0-9 A-Z` minus `I L O U`) used only for the 8-character receipt code.

**Keys and signatures**

- **Key pair** — a mathematical pair: a **private key** (kept secret) creates signatures; a **public key** (published) checks them. Nobody can forge a signature without the private key.
- **ECDSA P-256 / ES256** — the standard elliptic-curve signature algorithm (curve P-256, hash SHA-256). "ES256" is its name in web/JSON standards. Used by the six issuer keys.
- **JWK** — JSON Web Key: the JSON format for a public key (`kty`, `crv`, `x`, `y`) used for issuer keys.
- **ML-DSA-44** — the NIST post-quantum signature algorithm (FIPS 204, formerly Dilithium). "Post-quantum" = designed to stay secure against future quantum computers. Used by the log and both witnesses. Public key 1312 bytes, signature 2420 bytes.
- **Witness cosignature** — an independent signature over the same checkpoint note body. "Cosign" = sign the same bytes alongside someone else.

**Merkle log**

- **RFC 6962** — the public standard (from Certificate Transparency) that defines the Merkle tree, inclusion-proof and consistency-proof algorithms reproduced in `CONTRACT.md` §4.3. We use it instead of inventing our own tree.
- **C2SP checkpoint note** — the three-line text format (`origin`, `tree_size`, base64 root) that the log and witnesses sign (`CONTRACT.md` §6). C2SP is a public community that publishes shared transparency-log formats.
- **Advisory lock** — a Postgres lock that makes concurrent writers queue up (`pg_advisory_xact_lock`), so two simultaneous issues cannot get the same index.

**Server and hosting**

- **API / endpoint** — a URL the server answers (e.g. `GET /v1/checkpoint`). **JSON** is the text format of requests and responses.
- **FastAPI / Pydantic** — the Python web framework that routes API calls, and the library that checks request shapes and types.
- **Postgres / Supabase** — Postgres is the relational database; Supabase is a hosted Postgres service. We use it as a plain database only (no Supabase Auth, Storage or client SDK).
- **psycopg** — the Python driver that talks to Postgres. **Schema** = a named group of tables (`log`, `issuer`, `witness`).
- **Trigger** — a database rule that runs on every insert/update/delete; ours reject edits and deletes on log tables so append-only is enforced by the database itself, not just by app code.
- **RLS (row-level security)** — Postgres feature that restricts which rows a role can see. We enable it with no policies (deny all) and revoke rights, as a second lock on top of keeping the schemas unexposed.
- **Connection pooler** — Supabase's proxy (Supavisor) that shares a limited number of database connections among many short-lived function calls. *Transaction mode* (port 6543) reuses a connection per transaction, so no server-side **prepared statements** may be kept between queries (`prepare_threshold=None`); *session mode* (port 5432) keeps one connection for a whole session and is used only by local scripts.
- **Serverless function / cold start** — code Vercel runs on demand and then freezes; a "cold start" is the first request after a pause, which takes a few hundred milliseconds longer. There is no persistent local disk, and memory does not survive reliably.
- **Vercel / region / CDN / rewrite / env var** — Vercel hosts the site and function; the **region** (`bom1` = Mumbai) is where the function runs; the **CDN** serves static files from many locations; a **rewrite** in `vercel.json` sends `/v1/*` to the function; **environment variables** are secrets and settings injected at deploy time (`ENV.md`).

**Verifier app**

- **PWA (Progressive Web App)** — a website that can be installed on a phone's home screen and works offline. It needs a **manifest** (name, icons, start URL) and a **service worker**.
- **Service worker** — a background script the browser runs to serve cached files when the network is down. Ours precaches the **app shell** (HTML/CSS/JS/icons) and never caches `/v1/` responses.
- **IndexedDB** — the browser's built-in database, used here for keys, checkpoints, alerts, settings and a small history (never typed values).
- **WebCrypto** — the browser's built-in cryptography (`crypto.subtle`): SHA-256 and ECDSA verification, no library needed.
- **CSP (Content Security Policy)** — a response header that tells the browser which sources of scripts/styles/etc. are allowed. Ours allows only files from this site and no inline scripts or styles.
- **jsQR** — a small MIT-licensed JavaScript library that decodes a QR code from image pixels (camera frames or an uploaded photo).
- **QR** — the square barcode. Ours is printed on each record; the receipt bytes are described in `CONTRACT.md` §7.

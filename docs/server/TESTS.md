# Server tests, attack suite, benchmarks

Everything here is run by P1 (or P3 before submission). Results go in `docs/server/RESULTS.md` (a table: test id, what ran, result, notes). **A claim without a test result in `RESULTS.md` is not a claim.**

## 1. Setup

- Tests need a **Postgres** database they may destroy. Use a dedicated Supabase project (free) or local Docker (`docker run --rm -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16`). Never point tests at the live project.
- Env for tests: `TEST_DATABASE_URL` (direct/session connection, port 5432 or local), and the app env `KEYS_JSON` (generate with `scripts/gen_keys.py` — **test keys only**), `CONSOLE_TOKEN=test-token`, `LOG_ORIGIN=test.bharat-log.local/log`.
- A session fixture: drop schemas `log, issuer, witness` cascade → execute `docs/server/schema.sql` → run `scripts/init_registry.py` logic against that DB → yield. Tests that need a clean log call the same reset helper. (Row triggers do not block `DROP SCHEMA`, so this is the only reset path.)
- HTTP tests use `httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test")` — no real network, no Vercel needed. DB code must read `DATABASE_URL`, which the fixture sets to `TEST_DATABASE_URL`.
- Commands:

```
pip install -r requirements.txt -r requirements-dev.txt
export TEST_DATABASE_URL=postgresql://...
export KEYS_JSON="$(python scripts/gen_keys.py)"
export CONSOLE_TOKEN=test-token LOG_ORIGIN=test.bharat-log.local/log
pytest tests/ -q                       # unit + API + attack suite
pytest tests/ -q -m benchmark -s       # benchmarks (needs 1-lakh seed, see §5)
```

Mark slow/benchmark tests with `@pytest.mark.benchmark`.

### PowerShell setup (Windows)

Use a throwaway Postgres database named `bharatlog_test`; the integration
fixture drops and recreates the `log`, `issuer`, and `witness` schemas. Never
use a production or shared database. Start Postgres in a separate terminal,
for example:

```powershell
docker run --name bharatlog-pg-test --rm -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=bharatlog_test -p 5432:5432 postgres:16
```

In the repository root, configure the disposable target and fresh test keys.
The confirmation variable is a safety guard, not a substitute for checking
the database name:

```powershell
$env:TEST_DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:5432/bharatlog_test"
$env:DATABASE_URL = $env:TEST_DATABASE_URL
$env:DIRECT_URL = $env:TEST_DATABASE_URL
$env:BHARATLOG_TEST_DB_CONFIRM = "bharatlog_test"
$env:KEYS_JSON = (python scripts\gen_keys.py)
$env:CONSOLE_TOKEN = "integration-test-token"
$env:LOG_ORIGIN = "test.bharat-log.local/log"
python -m pytest tests\ -q
```

The test command resets the disposable schemas. For an interactive local UI
check, run it first, then start `python -m uvicorn api.index:app --reload --port 8000`
in the same configured PowerShell session and open
`http://localhost:8000/issuer/` and `http://localhost:8000/monitor/`. Use only
synthetic samples. The issuer Console token is `integration-test-token`.
Complete the manual checklist in §6 at both desktop width and 360 px mobile
width. Stop Uvicorn and the disposable database when finished; never point
these commands at a live project.

## 2. Vector tests (`tests/test_vectors.py`) — must match `docs/fixtures/v1/fixtures.json`

| id | check |
|---|---|
| V1 | `jcs(fields)` equals `records[i].h_fields` input (hash equals `h_fields`) for all 4 fixture records |
| V2 | `commitment_preimage(...)` string equals `records[i].commitment_preimage`; SHA-256 equals `commitment` |
| V3 | `leaf = SHA-256(0x00‖commitment)` equals `leaf`; `prev_leaf` of record 3 equals `leaf[1]` |
| V4 | `MTH(leaves[0:3])` = `roots["3"]`, `MTH(leaves)` = `roots["4"]` |
| V5 | `PATH(m, leaves[:n])` equals `proofs[label]` for `0@3, 1@3, 2@3, 1@4, 3@4`; `verify_inclusion` true |
| V6 | `PROOF(3, leaves)` equals `consistency["3->4"].path`; `verify_consistency` true; tampered path false |
| V7 | `note_body(origin, size, root)` equals `checkpoints.A/B.note_body`; `ML_DSA_44.verify` accepts `log_sig` and both witness sigs with `TEST-KEYS-ONLY.json` |
| V8 | QR bytes for `R1_idx1_at_3` and `R3_idx3_at_4`: decode → re-encode equals `qr_hex`; `receipt_code` equals fixture (`WQAC-SE31` for R1) |
| V9 | Issuer ECDSA raw `r‖s` verify for every fixture record against its JWK |
| V10 | Round-trip using a freshly generated key set: every signature produced by our code verifies (ML-DSA, ES256 raw) |

Also assert our signer produces 64-byte raw signatures verifiable by WebCrypto-style raw verify (the fixture generator already proves the algorithm; this checks the server's implementation).

## 3. API acceptance (`tests/test_api.py`)

| id | scenario | expects |
|---|---|---|
| T01 | `GET /healthz`, `/v1/params`, `/v1/keys` on fresh DB | 200, shapes per API.md; params lists all six types with patterns/enums; keys include log + 2 witnesses + 6 issuers; no private material anywhere in responses |
| T02 | Issue income certificate via `/issuer-api/issue` (sample 1) | 201; index 0, tree_size 1; checkpoint has 2 witness cosigs; PDF non-empty; `pdf_url` fetch returns `%PDF` |
| T03 | `GET /v1/proof/0?tree_size=1` | path `[]`, root equals checkpoint root; leaf equals response leaf |
| T04 | `GET /v1/checkpoint`, `?size=1`, `?size=99` | 200, 200, 404 `CHECKPOINT_NOT_FOUND` |
| T05 | Issue the remaining five samples + land correction (full lifecycle: 8 entries) | each 201; tree size increments; witness cosigs present every time; `/v1/entries` newest first; `/v1/entry/1` becomes `superseded`, `superseded_by_index` points to correction; revoke an entry → status `revoked` |
| T06 | Auth: no token, wrong token on `/issuer-api/*` | 401 `CONSOLE_TOKEN_INVALID`; `/v1/*` needs no token |
| T07 | Token compare is constant-time (`hmac.compare_digest`) | code inspection + unit test with monkeypatched compare |
| T08 | `POST /v1/entries` direct with valid signed body (compute signature in test with the issuer private key from `KEYS_JSON`), then repeat the same body | first 201; second 200 with same index and no new entry |
| T09 | `/v1/consistency?from=1&to=N`, `from=N&to=N`, `from=0`, `from>to`, unknown size | 200, 200 empty path, 400 `INVALID_RANGE`, 400, 404 |
| T10 | `/v1/entries` paging: `limit`, `before`, `has_more`, `entries=[]` at `before=0` | correct windows; invalid params → 422 `INVALID_REQUEST` |
| T11 | Body PDF determinism: render the same sample twice | SHA-256 equal; `h_doc` equals hash of **body** PDF, not final PDF |
| T12 | `backfilled`: set sample `issued_at` = 10 days before today when issuing | response `backfilled: true`; today's issue `false` |
| T13 | Correction errors: natural-key field changed; non-current target; unknown record id | 422 `NATURAL_KEY_IMMUTABLE` with `details.fields`; 409 `RECORD_NOT_CURRENT` with `current_record_id`; 404 `RECORD_NOT_FOUND` |
| T14 | `/v1/status` | `tree_size`, `latest_checkpoint.fully_cosigned`, each witness lag 0, `alerts: []` |
| T15 | `/v1/params` field rules | unit table: valid samples pass, lower-case names / wrong date / bad enum / extra key / missing key / wrong decimal places fail with `422 INVALID_FIELDS` and `details.errors[]` |
| T16 | `GET /v1/entries/{index}` for every entry | no `fields`, `salt`, `qr`, `issuer_sig` or names anywhere in `/v1/*` JSON (scan serialized responses for sample names/numbers) |
| T17 | Unknown routes / methods | 404 `NOT_FOUND` / 405 with error envelope, no stack traces |

## 4. Attack suite (`tests/test_attacks.py`)

These are the claims the project makes. Each test sets up its own schema via the reset fixture, performs the attack, and asserts the detection path. **A1–A14 must all pass before submission.**

| id | Attack (what a bad actor does) | Expected detection (asserted) |
|---|---|---|
| **A1** | Edit a logged field in `issuer.records.fields` (120000 → 1200000) | Log is untouched. `GET /v1/entries`, `/v1/proof`, `/v1/checkpoint` unchanged; a verifier holding the original paper still gets `VERIFIED`; a re-rendered PDF from tampered fields + new receipt would carry a different `h_fields` → its leaf ≠ `log.entries.leaf_hash` at that index (test recomputes and asserts inequality). Private-store tampering cannot mint a log entry. |
| **A2** | `UPDATE log.entries SET record_type=…` or `created/logged_at` | Postgres trigger raises: `bharatlog: UPDATE on log.entries is not allowed (append-only)` |
| **A3** | `DELETE FROM log.entries`, `TRUNCATE log.entries` | Trigger raises (append-only) for both |
| **A4** | `UPDATE`/`DELETE`/`TRUNCATE` on `log.checkpoints`, `log.witness_cosigs`, `log.nodes`, `witness.cosigs`, `witness.evidence` | Trigger raises for every statement |
| **A5** | **Same-size rewrite.** DB owner disables triggers, replaces leaf 0 in `log.entries` with a new leaf, rewrites `log.nodes`, inserts a *new* checkpoint at the same `tree_size` (after deleting the old row) signed with the real log key, re-enables triggers. Call `POST /v1/witness/witness-a/tick` (and b) | Response `action: "refused"`, `reason: "root_mismatch_same_size"`, `evidence_id` set. `witness.state` unchanged. `/v1/witness/witness-a/evidence` contains previous vs presented root/note body; `/v1/status.alerts` non-empty. Evidence insert is not duplicated on a second tick. |
| **A6** | **History rewrite + growth.** Same as A5 but append a further entry and checkpoint at size N+1 with a root that is not an extension of the witness's cosigned checkpoint. Tick | `refused`, `reason: "consistency_failed"`, evidence has `consistency_path` (or `null` if sizes make it empty — then reason still consistency_failed), `/v1/status.alerts` non-empty. A verifier holding the witness-cosigned size-3 checkpoint and fetching a consistency proof from the rewritten log gets a proof that fails `verify_consistency` → `FORK_DETECTED`. |
| **A7** | **Rollback.** Delete the newest checkpoint row (and later ones) with triggers disabled so the latest checkpoint is smaller than what the witness cosigned. Tick | `refused`, `reason: "tree_size_regressed"`; evidence published. |
| **A8** | **Backdate.** (a) `UPDATE log.entries SET logged_at = now() - interval '30 days'` | Trigger raises (A2). (b) `POST /v1/entries` with a `logged_at` field in the body: server ignores/rejects unknown keys — logged_at in response is now. (c) Legitimate-looking backfill: console issues with old `issued_at` → `backfilled: true`; `/v1/entry/{i}` shows `logged_at` months later; monitor's issued-vs-logged comparison shows it. (d) DB-owner backdate with triggers disabled changes `logged_at`, but every signed checkpoint still commits to the leaf; the only way to keep the log valid is a new checkpoint, which witnesses cosign **with today's time** — the witness `signed_at` is the earliest attested "seen no later than" time. Assert: witness `signed_at` ≈ now, not the backdated value. |
| **A9** | **Forged issuer signature.** `POST /v1/entries` with `issuer_sig` from another issuer key / flipped byte / signature over different commitment | `422 INVALID_ISSUER_SIG`; nothing appended |
| **A10** | **Self-minted certificate.** Attacker generates their own P-256 key, signs a commitment claiming `issuer_key_id: TEH-HAVELI`, submits via `POST /v1/entries`; and separately shows it to the verifier | Server: `422 INVALID_ISSUER_SIG` (registry holds the real public key). Verifier against fixtures: issuer sig fails → `ALTERED` |
| **A11** | **Duplicates & chain abuse.** (a) second `/issue` with same natural key while live; (b) `/correct` on an entry already superseded; (c) `POST /v1/entries` correction with `prev_leaf` of a non-head version; (d) `POST /v1/entries` correction with a `link_token` that belongs to another chain; (e) `POST /v1/entries` `kind=issue` with non-zero `prev_leaf` | (a) 409 `DUPLICATE_LIVE_RECORD` with `existing_index`, `existing_leaf`, `existing_version` (+ `existing_record_id` from console); (b) 409 `RECORD_NOT_CURRENT`; (c) 409 `LINK_TOKEN_MISMATCH` or `DUPLICATE_LIVE_RECORD` per API.md row 7; (d) same; (e) 422 `INVALID_PREV_RULE`. No extra rows appended in any case. |
| **A12** | **QR transplant.** QR from a land extract (record A) is presented with fields of a different record (record B, even same issuer) | Recomputed leaf/root ≠ receipt root → `ALTERED` (tested in verifier harness with fixtures; server-side test asserts that changed fields change `leaf`, and that `issuer_sig` is over the commitment and therefore fails too) |
| **A13** | **Key lifecycle.** Revoke `SDO-HAVELI` in `log.keys` (`status='revoked'`, `revoked_at=now()`), then try to issue a caste certificate; try to insert a new entry with `kind=issue` using that key via `POST /v1/entries` | Console: `422 ISSUER_KEY_REVOKED`. `POST /v1/entries`: `422 ISSUER_KEY_REVOKED` / `ISSUER_KEY_NOT_ACTIVE`. `/v1/keys` shows status and `revoked_at`. Existing entries remain verifiable (verifier rule 3 applies only to `issued_at` after `revoked_at`). |
| **A14** | **Direct data access as `anon` / `authenticated`** (on Supabase; skipped if roles don't exist locally): `SET ROLE anon; SELECT * FROM log.entries;` and same for `issuer.records`, `witness.evidence` | permission denied for schema / table. If roles are absent the test checks RLS is enabled and no policies exist (`pg_class.relrowsecurity`, `pg_policies` count 0) and no grants to `public`, `anon`, `authenticated` remain. |

Notes for A5–A7: the test has `KEYS_JSON`, so it can sign the forged checkpoint with the real log key — that is the strongest DB-level attacker (someone who stole the log key but not the witness keys, and cannot change independent witness state). Also assert that `witness-a` and `witness-b` both refuse independently (two evidence rows total).

## 5. Benchmarks (`tests/test_benchmarks.py`, `scripts/seed.py`)

Setup: fresh schema; `python scripts/seed.py --count 100000 --direct-url "$DIRECT_URL"` inserts 100,000 hash-only leaves + nodes (no fields, no PDFs, no issuer.records) and **one** checkpoint at size 100,000, ticks both witnesses. Seed appends synthetic leaves in the same way the app would: `leaf = SHA-256(0x00‖commitment)` with random 32-byte commitments (`os.urandom`) — they are opaque hashes, so nothing in the log identifies them as seeded. Report seed wall time separately.

| id | measurement | method | target |
|---|---|---|---|
| B1 | Inclusion proof at tree size 100,000 | `GET /v1/proof/{random index}` via ASGI client, 200 calls, report p50/p95/p99 and `len(path)` | p95 **< 100 ms**; path length 16–17 |
| B2 | Consistency proof 50,000 → 100,000 | `GET /v1/consistency` × 100 | p95 < 100 ms |
| B3 | Checkpoint + entry + status reads | 200 calls each | p95 < 50 ms |
| B4 | Proof verification on the server's own verifier (`verify_inclusion`, 10,000 random receipts at 100k) | in-process timing | mean < 1 ms; **every proof verifies** |
| B5 | Receipt QR size at 100k | build QR for an entry | `203 + 32×17 = 747 B` (or 843 B for 2^20 scale) |
| B6 | Single interactive issue on a 100k log | `POST /issuer-api/issue` (mock DB via ASGI) | **< 2 s** end-to-end including PDF render + both witness ticks + final PDF |
| B7 | Bulk seed | `scripts/seed.py` wall time + rows/sec | report only; should complete in a few minutes |
| **B8** | **"1 lakh records, proof verify under 2 seconds"** — the end-to-end claim | Time from having a receipt (QR bytes) + typed fields → `VERIFIED` using the client-side verification path (P2's pure `public/verify/*.mjs` modules run under Node, or the PWA on a real phone for the manual figure): receipt parse, `h_fields`, commitment, leaf, fold 17 siblings, issuer sig (WebCrypto ECDSA), checkpoint log sig + 2 witness sigs (ML-DSA-44 verify ×3) against a cached checkpoint | **< 2 s** on a mid-range laptop and on the demo phone; typical expected < 300 ms. Report both server (B1) and client (B8) numbers. |

Record hardware, commit hash, date, and numbers in `RESULTS.md`. Do not claim timings measured on a different dataset than stated.

## 6. Manual UI checks (run against the deployed or local server before sign-off)

Issuer Console (`/issuer/`):

- [ ] Wrong token rejected; correct token unlocks; Lock returns to gate; token survives reload in the same tab only.
- [ ] Each of the six types: Fill sample → Issue → result panel shows index, receipt code, checkpoint with 2/2 witness chips; PDF opens, downloads and prints; Verification Block values match the typed values exactly.
- [ ] Leave a field blank / type lowercase name → inline validation message, no request sent.
- [ ] Issue same sample twice → 409 banner with entry link; Open existing record works.
- [ ] Land extract: Issue → Issue correction (change holder_name to `SUNITA RAJESH PATIL`, mutation `M-43`, date `2026-12-20`) → new entry, old one shows Superseded; both PDFs open; old record has no correction button.
- [ ] Revoke another record → confirm modal → status Revoked; verifier shows REVOKED banner (checked with P2).
- [ ] Backfilled: issue with `issued_at` 10 days ago → amber Backfilled callout + chip in Records.
- [ ] Records search/filter/refresh; detail drawer shows chain oldest → newest.
- [ ] 360 px viewport: no horizontal scrolling; buttons reachable.

Monitor (`/monitor/`):

- [ ] Head card verifies log + 2 witness signatures in the browser (green); temporarily corrupt `log_sig` in a mocked response (or via devtools) → red invalid.
- [ ] Consistency checker: check two distinct checkpoint sizes → valid; tamper one byte of the response path in devtools → INVALID.
- [ ] Tick now: after issuing a record the witnesses are already in sync → "already cosigned"; with a lagging witness (simulate by disabling auto-tick or delete latest cosig) → cosigned.
- [ ] Force a witness refusal in a test DB (A5 style) → red alert banner appears, evidence list shows previous vs presented roots.
- [ ] Entries pager, index lookup, deep link `?index=N`; entry expansion; no fields displayed anywhere.
- [ ] Auto-refresh updates tree size after an issue without resetting open sections; pauses when tab hidden.
- [ ] Key registry tables reflect a revoked key after reload.

## 7. Definition of done (server module)

- [ ] V1–V10, T01–T17, A1–A14 pass on a clean database; `RESULTS.md` filled with real numbers.
- [ ] `scripts/smoke.py --base <url>` (healthz → params → keys → checkpoint → proof of first entry → verify checkpoint sigs with `/v1/keys`) exits 0 against local and production.
- [ ] Fixtures untouched (`git diff --stat docs/fixtures` empty) unless a `contract:` commit says otherwise.
- [ ] `/v1/*` JSON contains no private fields (T16) and no secret ever appears in logs or error messages.
- [ ] Both frontends complete per `FRONTEND.md` and pass §6.

# Verifier tests

Two layers:

1. **`verifier-tests/run.mjs`** — plain Node 20+ script (no framework, no install), imports the *same* `public/verify/verify.mjs`, `sync.mjs`, `schemas.mjs`, `store.mjs`, `pdf.mjs` the browser uses, loads `docs/fixtures/v1/fixtures.json` + `TEST-KEYS-ONLY.json` and the record PDFs in `verifier-tests/fixtures/`, and runs T01–T46 with an in-memory store and a scripted fake `fetch`. Exit code 0 only if every case passes. Run from the repo root: `node verifier-tests/run.mjs`.
2. **Manual / browser checks** (S-series, P-series) done in Chrome/Android against the local server or the deployed URL. Results go in `verifier-tests/RESULTS.md`.

Test helpers you will need in `run.mjs`: `b64d`, `hex`, `utf8`, `sha256` via `crypto.subtle`; `ml_dsa44.sign(msg, sk)` from the vendored bundle to mint valid-signature forged checkpoints with the fixture keys; `makeReceipt(index, size, path, root, salt, h_doc, prev_leaf, sig, typeCode)` to build QR bytes; a `FakeStore` implementing the `store.mjs` interface in memory; a `fakeFetch(routes)` returning fixture objects or throwing.

Throughout: fixtures = `docs/fixtures/v1/fixtures.json`; keys = `TEST-KEYS-ONLY.json` (public halves into the cache unless a forged signature is being tested).

## A. Hashes, tree, signatures (fixtures)

| id | case | expect |
|---|---|---|
| T01 | `jcs(records[i].fields)` + SHA-256 for i = 0..3 | equals `records[i].h_fields` |
| T02 | commitment preimage + SHA-256 for i = 0..3 | preimage string equals `commitment_preimage`; hash equals `commitment` |
| T03 | leaf for i = 0..3; `prev_leaf` of record 3 | equals `leaf`; record 3 `prev_leaf` equals `leaf[1]` |
| T04 | fold `leaf[m]` with `proofs[label]` for `0@3, 1@3, 2@3, 1@4, 3@4` | ok, root equals `tree.roots[n]` |
| T05 | tamper one byte of a sibling; wrong index (1@3 with path of 2@3) | ok = false |
| T06 | fold with `index = 3, tree_size = 3` (valid structure, index out of range) | ok = false |
| T07 | `verifyCheckpoint` A and B, full key cache, threshold 1 | valid; logSigOk true; 2 valid witnesses |
| T08 | same with threshold 3 | logSigOk true; witnessValid 2 < 3 → not valid |
| T09 | flip a byte in log_sig; flip a byte in witness-a sig; witness key id unknown | logSigOk false; witnessValid 1 (still valid at threshold 1); invalid cosig ignored |
| T10 | replace `note_body` line 3 with a different root while `root_hash` unchanged | logSigOk false (note body check) |
| T11 | `verifyConsistency(3, 4, path, root3, root4)` from fixture; tampered path; `3→3` with empty path and equal roots; `3→3` unequal roots; `4→3`; `0→3` | true; false; true; false; false; false |
| T12 | issuer signature (fixture `issuer_sig`, `commitment`, issuer JWK) for all 4 records; one byte flipped; signature from record 0 checked against record 1's commitment | true; false; false |

## B. Receipt parsing

| id | case | expect |
|---|---|---|
| T13 | parse `R1_idx1_at_3` and `R3_idx3_at_4` from `qr_b64` | field values equal the receipt metadata (`index`, `tree_size`, `path` = `proofs[...]`, `root` = checkpoint root, `salt/h_doc/prev_leaf` = record, `issuer_sig` = record); `receiptCode(leaf)` equals `WQAC-SE31` / fixture value |
| T14 | truncate by 1 byte; append 1 byte; empty input | unreadable |
| T15 | version 0 and 2; type hint 0 and 7; `tree_size` 0; `path_len` 1 with length of L=2 | unreadable |
| T16 | `path_len = 33` with matching length (1227 bytes) and `path_len = 255` | unreadable |
| T17 | `R1` with index patched to 3 (== tree_size) | parses; offline verdict with fixture cache → `ALTERED`, reason `ROOT_MISMATCH` |

## C. Verdict matrix (offline, `decideVerdict`)

Setup unless stated: key cache from fixture public keys, checkpoint A (size 3) cached, threshold 1, receipt `R1`, typed values = record 1 fields, `issued_at` 2027-01-14, record type `land_extract_7_12`.

| id | change to the setup | expect |
|---|---|---|
| T18 | none | `VERIFIED` / `OK`; `online.ran === false`; evidence object has required keys, `not_proven` 3 items, and contains no `secret_key`/`private_jwk`/`"d"` values |
| T19 | fixture record 3 + receipt `R3` + checkpoint B | `VERIFIED` |
| T20 | alter a format-valid field (e.g. `area_hectare` `0.40` → `0.41`; `holder_name` → another uppercase name; `mutation_no` → `M-44`) | `ALTERED` / `ROOT_MISMATCH` |
| T21 | `issued_at` `2027-01-14` → `2027-01-15` | `ALTERED` / `ROOT_MISMATCH` |
| T22 | flip a byte of `issuer_sig` in the receipt | `ALTERED` / `ISSUER_SIG_INVALID` (not ROOT_MISMATCH) |
| T23 | typed record type `income_certificate` (QR hint still land) with income schema fields | `ALTERED` / `ISSUER_SIG_INVALID` (issuer key TEH-HAVELI; root also differs) |
| T24 | empty key cache, even with altered fields | `STALE_CHECKPOINT` / `NO_KEYS` |
| T25 | keys cached, no checkpoints; then altered fields + no checkpoints | `STALE_CHECKPOINT` / `CHECKPOINT_NOT_CACHED`; then `ALTERED` (row 2 beats row 4) |
| T26 | REV-HAVELI issuer key missing from cache | `ALTERED` / `UNKNOWN_ISSUER_KEY` |
| T27 | REV-HAVELI cached with `status:"revoked"`, `revoked_at:"2027-01-13T10:00:00Z"` then `issued_at` 2027-01-14 → `ISSUER_KEY_REVOKED`; `revoked_at:"2027-01-14T23:59:00Z"` (same UTC date) → `VERIFIED`; `revoked_at:"2027-01-20T00:00:00Z"` → `VERIFIED`; status revoked without `revoked_at` → `VERIFIED` | as listed |
| T28 | cached checkpoint A with `log_sig` flipped | `STALE_CHECKPOINT` / `CHECKPOINT_LOG_SIG_INVALID` (row 4b beats row 5) |
| T29 | cached checkpoint A with 0 valid cosigs (threshold 1) → `STALE_CHECKPOINT` / `CHECKPOINT_NOT_COSIGNED`; with only witness-a valid and threshold 2 → `STALE_CHECKPOINT`; same with threshold 1 → `VERIFIED`; duplicate witness-a entry twice at threshold 2 → still `STALE_CHECKPOINT` (distinct witnesses) | as listed |
| T30 | cached checkpoint at size 3 whose `root_hash` is fixture B's root (signatures valid over its note body) | `FORK_DETECTED` / `CHECKPOINT_ROOT_MISMATCH` |
| T31 | `validateTyped`: lowercase name `Sunita R Patil`; `area_hectare: "0.4"`; `mutation_date: "2026-02-30"`; enum `purpose: "scholarship"`; extra key; missing `hissa`; `issued_at: "14/01/2027"` | each rejected with a field-specific error; trimming outer spaces around a valid value is accepted |

## D. Sync and online checks (`sync.mjs` + `runOnlineChecks` with fake fetch)

Build fake responses from fixtures. Forged checkpoints are signed with the fixture secret keys via `ml_dsa44.sign`. Every test asserts the cached objects after the operation.

| id | case | expect |
|---|---|---|
| T32 | first sync: `/v1/keys` (fixture public keys), `/v1/params` (origin `fixtures.bharat-log.test/log`, threshold 1), `/v1/checkpoints?since_size=0` → [A, B], `/v1/consistency?from=3&to=4` → fixture path | store has 3+2+6 keys, 2 checkpoints, consistency verified; `meta.origin` and `last_sync_at` set; no alerts. Then online verify R1: latest = B, consistency 3→4 ok, proof `1@4` ok, entry record 1 `status:"superseded"`, `superseded_by_index:3` → `VERIFIED` with `online.ran:true`, lifecycle superseded; online verify R3: entry record 3 current → `VERIFIED`, backfilled false |
| T33 | repeat sync with identical responses; snapshot cached checkpoint objects and keys before/after | 0 added, no alerts, cached objects deep-equal (never overwritten) |
| T34 | cached A and B; fake server now returns checkpoint at size 4' (same size, different root, valid log + witness signatures, valid consistency from 3) | alert `FORK`, cached size-4 checkpoint unchanged, nothing new added |
| T35 | cached A; fake server returns size 4'' checkpoint (valid signatures, but consistency proof from 3 fails) | alert `FORK` (consistency), size 4 not cached, size 3 intact |
| T36 | new checkpoint at size 4 with zero valid witness signatures | no alert; not cached; sync stops with note; after adding valid cosigs and syncing again → cached, total 2 |
| T37 | server returns a different public key for `REV-HAVELI` (same key id); later checkpoints signed by that new key | alert `KEY_SUBSTITUTION`; cached issuer key unchanged; checkpoints depending on the new key fail verification and are not cached |
| T38 | online: cached A valid; server latest = valid B (size 4); proof for index 1 at size 4 tampered → `NOT_IN_LOG` / `PROOF_INVALID`; instead `entry.leaf` different → `NOT_IN_LOG` / `LEAF_MISMATCH`; instead `/v1/proof/1` or `/v1/entry/1` returns 404 → `NOT_IN_LOG` / `ENTRY_MISSING` | as listed (offline rows all passed first) |
| T39 | online fork: latest checkpoint at size 5 validly signed + cosigned but consistency 3→5 path fails → `FORK_DETECTED` / `CONSISTENCY_FAILED`; latest valid checkpoint at size 2 (rollback) → `FORK_DETECTED` / `LOG_ROLLBACK`; latest checkpoint with valid signatures but `origin` different → `FORK_DETECTED` / `ORIGIN_MISMATCH` | as listed |
| T40 | online incomplete: fetch throws → stays `VERIFIED`, `online.ran:false`, `online_skipped_reason:"network"`; latest checkpoint without valid witness cosig → stays `VERIFIED`, `online_skipped_reason:"untrusted_checkpoint"`. Lifecycle/backfill mapping from `entry`: `status:"revoked"` + successor → lifecycle revoked; `logged_at` 10 days after `issued_at` (IST) → backfilled true; 1 day after → false; same day → false | as listed |
| T41 | pure-JS `softcrypto.sha256` vs WebCrypto for lengths 0–1000 (block boundaries) and every fixture commitment preimage | identical digests |
| T42 | pure-JS `softcrypto.verifyP256` on every fixture issuer signature (valid, flipped bit, wrong message) and 8 random WebCrypto P-256 signatures | valid accepted, tampered rejected |
| T43 | `crypto.subtle` removed (plain-HTTP simulation, `getRandomValues` kept): offline + online verdict and full `sync` | `VERIFIED`, sync stores 2 checkpoints, no alerts |
| T44 | PDF reader: every fixture PDF in `verifier-tests/fixtures/manifest.json` (all six record types, both fixture receipts, a tampered receipt, and a body-only PDF) with real jsQR decoding | `record_type`, `issued_at` and every field equal the manifest; QR receipt code/index/tree_size match the fixture receipt; the body-only PDF has no receipt and no receipt code |
| T45 | Auto-filled PDF data through `validateTyped` + `decideVerdict` against the fixture cache | `land-r1.pdf` and `land-r3.pdf` → `VERIFIED` / `OK`; `tampered-income.pdf` → `ALTERED` / `ISSUER_SIG_INVALID`, computed receipt code differs from the QR receipt code |
| T46 | PDF robustness: non-PDF bytes; a PDF decoded with QR extraction disabled; PDFs truncated at 20, 200, half and -20 bytes | non-PDF throws `Not a PDF file`; no QR → receipt null but printed fields still extracted; truncated PDFs never crash with an unexpected error |

## E. Browser, PWA and security checks (manual, record in RESULTS.md)

| id | check | pass condition |
|---|---|---|
| S01 | Precached shell completeness: read `PRECACHE` in `sw.js`, request every URL from a static server | all 200; list includes every `.mjs`/`.js`/`.css`/vendor/icon file the app loads |
| S02 | Offline after one sync: DevTools → Offline → hard reload on `#/` → verify fixture-like landed record (or a locally issued one whose checkpoint is cached) | app loads from cache; verdict `VERIFIED` offline; sync buttons disabled with helper text |
| S03 | Network log across all screens | zero requests to other origins; `/v1/*` requests only during sync / online checks; no request when verifying offline |
| S04 | CSP: console on every screen + flow | zero CSP violations; `grep -nE 'on[a-z]+="|<script>|style="' public/verify/index.html public/verify/*.js` finds none (except JSON-LD/none) |
| S05 | Privacy: verify once, then dump IndexedDB (`JSON.stringify` of all stores) and search for a typed value (e.g. `SUNITA`, `DEMO-712`, `0.40`) | not found; `history` holds only verdict, record_type, index, tree_size, receipt_code, mode, at |
| S06 | `localStorage` and `sessionStorage` after use | empty (language may live in IndexedDB `meta`, not web storage) |
| S07 | Add-only cache: sync twice; confirm IndexedDB `checkpoints` rows have identical `received_at` and contents | unchanged |
| S08 | Settings → Clear all local data | keys/checkpoints/history/alerts empty; snapshot card shows "Not synced yet"; app shell still loads offline |
| S09 | Manifest & install: Lighthouse installable / Chrome "Install app" | installs; standalone window opens at `/verify/`; icons show |
| S10 | Camera paths: allow, deny, no camera, torch unavailable | live scan works; denial shows the upload sheet; uploaded image of a printed/screen QR decodes; unreadable QR shows the strip and keeps scanning |
| S11 | Keyboard-only flow (upload path) and screen reader labels on icon buttons | complete verification possible without touch/mouse; buttons have accessible names |
| S12 | Update flow: bump `APP_VERSION` + `PRECACHE` change | "A new version is ready" toast; Reload activates the new worker and old cache is deleted |
| S13 | Alert displays: seed fake alerts in IndexedDB (FORK, KEY_SUBSTITUTION) and open Witnesses | red cards with plain descriptions + technical details |
| S14 | Plain-HTTP origin (no `crypto.subtle`): sync, upload QR image, enter values, verify | `VERIFIED` with online check; receipt code matches; no console errors |
| S15 | Upload record PDF on the home screen: form prefilled with receipt + printed values; then verify. Also non-PDF file, body-only PDF, and a second record type | `#/enter` prefilled (record type, issued date, every field); `✓ Verified`; network log shows no PDF upload (same-origin `/v1/*` GETs only); toasts for non-PDF / missing receipt; stays on home and buttons re-enable |
| S16 | Installed PWA on HTTPS: update from previous version, then PDF upload | "A new version is ready" toast; Reload activates the new worker, deletes the old cache and precaches the new files; PDF upload verifies inside the installed shell |

## F. Performance (record real numbers in `verifier-tests/RESULTS.md`)

| id | measurement | method | target |
|---|---|---|---|
| P01 | `parseReceipt → decideVerdict` with a 17-sibling path, fixture keys, 3 ML-DSA verifies + 1 ECDSA + 18 SHA-256 | Node 20+ / Chrome, 200 iterations, report p50/p95 | p95 **< 300 ms** on laptop |
| P02 | same on the demo Android phone (or on-screen `timings` in the evidence JSON) | 20 runs | **< 2 s** every run |
| P03 | jsQR decode of a 747-byte QR image rendered at ~600 px (photo-like: one screenshot, one photo with slight tilt/blur) | desktop + phone | < 500 ms typical; decodes both |
| P04 | End-to-end online verification on a 1-lakh-entry log: sync (single checkpoint), scan, type, verify, online checks | deployed URL + phone | total < 2 s after typing; record |
| P05 | Cold offline load of the PWA (airplane mode, app closed) | phone | app interactive < 2 s |

The bonus claim — **"verify a proof in a 1-lakh record log in under 2 seconds"** — is evidenced by P01/P02/P04 plus server B1/B8 in `docs/server/TESTS.md`.

## Definition of done for P2

- [ ] `node verifier-tests/run.mjs` → T01–T46 pass, exit code 0, no network access.
- [ ] S01–S16 checked on local + deployed, P01–P05 measured; `verifier-tests/RESULTS.md` filled (commit, date, device, numbers).
- [ ] Every screen, state and copy block in `UI.md` exists; offline and online paths exercised on a real phone.
- [ ] `docs/fixtures/v1/` untouched.

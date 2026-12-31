# Verifier results

Local working tree based on 4f6606e, 2026-12-31 (Windows local date). Intel Core i5-7200U, Node 26.7.0, desktop Chrome headless at 320 × 680. Synthetic fixture API on loopback with the verifier CSP from vercel.json. No database or external API.

## Node

Run `node verifier-tests/run.mjs --bench` from the repository root. All 43 cases passed with the following interpretations.

- T41–T43 cover the pure-JS fallback used on plain-HTTP origins (where `crypto.subtle` is undefined; verifier app 1.0.2): SHA-256 digests match WebCrypto, ES256 verification accepts every fixture issuer signature and random P-256 signatures and rejects tampered ones, and a full offline + online verdict plus `sync` succeeds with `crypto.subtle` removed.

- T20 and T21 check ALTERED / ISSUER_SIG_INVALID under VERIFY.md §6. Editing a field or date changes the signed commitment. Both tests also assert a failed root comparison. TESTS.md lists ROOT_MISMATCH as the reason.
- T32 uses the nine public keys in the fixture (one log, two witnesses, six issuers). TESTS.md lists eleven.
- T30, T34, T35 and T39 use signed test checkpoints generated with fixture keys. T34 checks the same-size conflict branch. The normal API only returns sizes greater than the cursor.

## Local browser checks

| Check | Result |
| --- | --- |
| S01 | All 17 precache resources loaded (app 1.0.2 adds `softcrypto.mjs`). |
| S02–S04 | Offline reload and verification returned WQAC-SE31. No API requests during offline verification. No third-party app requests, console errors or CSP violations observed. |
| S05–S06 | IndexedDB contained no checked field values or receipt signature. Local and session storage empty. Evidence download contained the online VERIFIED result. |
| S07–S08 | Repeat sync preserved checkpoint contents and timestamps. Clear all removed keys and the offline shell still loaded. |
| S09 | Manifest and icons precached. Standalone installation pending. |
| S10 | Camera unavailable fallback, simulated camera stream and PNG upload passed. Physical camera, permission denial and torch pending. |
| S11 | Keyboard upload, date and field entry, submission and offline verdict passed. Screen reader test pending. |
| S12 | Simulated update from 1.0.0 to 1.0.1. Reload activated the new worker and removed the old cache. Cache bumped to 1.0.2 for `softcrypto.mjs`. |
| S14 | Plain HTTP origin (`http://100.113.190.92:8000/verify/`, `isSecureContext=false`, no `crypto.subtle`): sync stored 10 checkpoints and 2 witnesses; uploaded QR + typed Verification Block → `✓ Verified`, online check passed, 2/2 witness signatures, receipt code matched. No console errors. |
| S13 | Seeded fork and key substitution alerts appeared on Witnesses. |

## Performance

- P01, 200 Node runs, 747-byte receipt, 17 siblings, 131,072 leaves, one issuer signature and three checkpoint signatures. Median 4.59 ms, p95 7.27 ms.
- P03, desktop Chrome, synthetic 747-byte QR at 600 px. Ten decodes took 45.8–75.4 ms. A simulated 2° tilt and 0.4 px blur took 69.5 ms.
- P02, P03 phone and physical photo, P04 and P05 need a phone and deployed test log. Deployed S-series and printed PDF checks are pending.

# Server verification results

These checks were run for the implementation pushed to branch `sachin` as
`910c129`. They are not a P1 sign-off. The live database was not read or
modified. Database integration ran against a temporary local Postgres 18
cluster and test-only keys; no production URL or credentials were used.

| Check | Result | Notes |
|---|---|---|
| Earlier guarded disposable-DB run: `python -m pytest tests -q` | 182 passed | Unit, fixture-vector, mocked API, PDF, issuer helper/auth, static-route tests, and the Postgres issuer lifecycle integration test. |
| Current workspace run: `python -m pytest tests\\ -q` | 181 passed, 1 skipped | The disposable-Postgres integration case was skipped in this run; do not treat this as the complete database acceptance run. |
| `python -m compileall -q server scripts tests` | Passed | Python syntax/bytecode compilation. |
| `node --check public\\issuer\\app.js`, `public\\monitor\\app.js`, `public\\monitor\\verify.mjs` | Passed | Static ESM syntax checks. |
| Vendored ML-DSA-44 fixture check | Passed | Fixture checkpoint A verifies; altered message does not verify. |
| Browser consistency-proof fixture check | Passed | Fixture consistency proof `3 → 4` verifies. |
| Static browser inspection | Partial | Issuer token gate and Monitor loaded at 360 px with no horizontal overflow. Static preview has no API, so live flows and issuer/monitor states against FastAPI were not exercised in a browser. |
| `tests/test_issuer_postgres.py` | Passed | Fresh local Postgres database; issue, read private record, verify body/final PDF persistence and download, reject duplicate, correct, revoke, check public privacy, and reject unauthenticated detail access. |
| API acceptance T01–T17 and attack suite A1–A14 | Not run | Requires a disposable database; the full suites are still outstanding. |
| Seed, smoke, and performance benchmarks | Not run | Requires a prepared disposable database/API environment. B8 also depends on the P2 verifier. |
| Rendered-PDF visual/print inspection | Not run | Deterministic bytes and receipt-overlay generation have unit coverage; printed QR dimensions still need manual verification. |
| Deployed/mobile UI checklist | Not run | Requires a running API and a test deployment/device. |

Never use the live project for schema resets, seed operations, or integration
tests. Use a dedicated throwaway database and follow
[`TESTS.md`](TESTS.md) before recording database or performance results.

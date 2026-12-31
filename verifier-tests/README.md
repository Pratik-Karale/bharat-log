# verifier-tests/

**Owner: P2.** Node 20+ test harness for the verifier PWA. `node verifier-tests/run.mjs` imports the same `public/verify/*.mjs` modules the browser uses and runs T01–T40 from `docs/verifier/TESTS.md` against `docs/fixtures/v1/`, with no network access. Browser/PWA checks S01–S13 and performance P01–P05 are manual and recorded in `RESULTS.md`.

Run `node verifier-tests/preview.mjs` from the repository root and open
http://localhost:5501/verify/ for a local preview with synthetic public fixtures.
Stop it with Ctrl+C. The preview uses its own origin to keep test keys separate.
For live sync, use the configured FastAPI server at http://localhost:8000/verify/.

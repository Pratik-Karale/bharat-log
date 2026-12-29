# tests/

**Owner: P1.** pytest suite implementing `docs/server/TESTS.md` (vectors V1–V10, API T01–T17, attacks A1–A14, benchmarks, manual UI checklist). Run with `pytest tests/ -q` against `TEST_DATABASE_URL` (a throwaway Postgres database — tests drop and recreate the `log`, `issuer`, `witness` schemas). Results go in `docs/server/RESULTS.md`.

No tests yet; this file is a placeholder so the folder exists in Git.

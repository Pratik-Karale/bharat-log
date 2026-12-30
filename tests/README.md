# tests/

**Owner: P1.** pytest suite implementing `docs/server/TESTS.md` (vectors V1–V10, API T01–T17, attacks A1–A14, benchmarks, manual UI checklist). The current fixture-vector and discovery tests do not connect to a database. The complete integration suite must run with `TEST_DATABASE_URL` set to a throwaway Postgres database; those tests drop and recreate the `log`, `issuer`, and `witness` schemas. Never use a live database for tests. Results go in `docs/server/RESULTS.md`.

Run the current tests from the repository root with `python -m pytest tests/ -q`.

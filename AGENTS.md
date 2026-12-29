# AGENTS.md — read this first

This repository is **spec-first**. The `docs/` folder is the source of truth; code follows it.

## Start here

1. [`docs/README.md`](docs/README.md) — index of every document, who owns it, what to read in what order.
2. [`docs/CONTRACT.md`](docs/CONTRACT.md) — the frozen cross-module contract (hashes, record schemas, QR bytes, API shapes, verdicts). **Do not change it unilaterally.**
3. Your module's `README.md`:
   - server → [`docs/server/README.md`](docs/server/README.md) (implementation in `server/`, `api/`, `public/issuer/`, `public/monitor/`, `scripts/`, `tests/`)
   - verifier → [`docs/verifier/README.md`](docs/verifier/README.md) (implementation in `public/verify/`, tests in `verifier-tests/`)
   - hosting → [`docs/hosting/README.md`](docs/hosting/README.md) (config in `vercel.json`, `.env.example`)

## Rules

- **Contract is frozen.** If something in `docs/CONTRACT.md` is wrong or missing, change it in a dedicated commit that updates `docs/fixtures/v1/` and says so in the message (e.g. `contract: ...`). Both modules must agree before merge.
- **Test vectors first.** `docs/fixtures/v1/fixtures.json` is normative. Code that disagrees with it is wrong, even if it looks right.
- **No PII in `log.*` or any public API response.** Only `issuer.*` (console-private) holds fields, salts and PDFs.
- **All data is synthetic.** Never commit or process real Aadhaar numbers, real certificates, or real personal data.
- **Module boundaries:** server code in `server/` + `api/`; verifier code in `public/verify/` only; hosting config in `vercel.json` + docs. Do not edit another module's folder without saying so.
- **No build step** for frontends: static HTML/CSS/ES modules, vendored libraries.
- **No demo/video content in this repo.** README and docs describe the system only.
- Secrets live in environment variables only. `.env` is git-ignored; `.env.example` lists names only.
- Verify a change before claiming it: run the module's tests from its `TESTS.md`.

## Current state

Spec v1 frozen 2026-12-29. Implementation folders contain placeholders. Build order: **server (P1) → verifier (P2) → hosting & integration (P3)**.

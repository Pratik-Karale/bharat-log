# api/

**Owner: P1.** `api/index.py` is the single Vercel Python function. It must:

1. add the repository root to `sys.path` (relative to this file, so it also works locally);
2. import the FastAPI app from `server.main` and expose it as `app`.

`vercel.json` rewrites `/healthz`, `/v1/*` and `/issuer-api/*` to this function. Everything else is static from `public/`.

Spec: `docs/server/README.md` ("Code layout") and `docs/hosting/VERCEL.md`.

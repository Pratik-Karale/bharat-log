# Supabase setup

Supabase is used as **managed Postgres only**: the database engine, nothing else. No Supabase Auth, Storage, Realtime, Edge Functions or client SDK. All access goes through the FastAPI function using the database owner connection string. Static frontends never talk to Supabase.

## 1. Create the project (~2 minutes + provisioning wait)

1. <https://supabase.com/dashboard> → **New project**.
2. **Project name**: `bharat-log`.
3. **Database password**: click Generate, then copy it somewhere safe (password manager). It is shown once. Characters like `@ : / ?` must be URL-encoded when placed in a connection URL.
4. **Region**: **South Asia (Mumbai) — `ap-south-1`** (same city as the Vercel function region `bom1`).
5. Plan: Free. Create and wait until the project status is healthy (~1–2 minutes).

## 2. Create the schema

1. Dashboard → **SQL Editor** → **New query**.
2. Paste the entire contents of [`docs/server/schema.sql`](../server/schema.sql).
3. **Run**. It should finish without errors.
4. Sanity checks in the same editor:

```sql
select table_schema, table_name from information_schema.tables
 where table_schema in ('log','issuer','witness') order by 1,2;
-- expect: log.entries, log.heads, log.keys, log.nodes, log.checkpoints, log.witness_cosigs,
--         issuer.records, witness.state, witness.cosigs, witness.evidence

select schemaname, tablename, rowsecurity from pg_tables
 where schemaname in ('log','issuer','witness');          -- every row: rowsecurity = true
select count(*) from pg_policies
 where schemaname in ('log','issuer','witness');          -- 0 policies

set role anon; select * from log.entries;                  -- must fail: permission denied for schema log
reset role;
```

The `anon` check may say `role "anon" does not exist` in some projects — that is fine; the grants section of `schema.sql` skips roles that don't exist.

### Resetting during early development only (destroys everything)

```sql
drop schema if exists log cascade;
drop schema if exists issuer cascade;
drop schema if exists witness cascade;
```

…then re-run `schema.sql`. **Never do this after records have been issued or shared**: checkpoints disappear, and every saved verifier cache will treat the new log as forged (`FORK_DETECTED`). For a clean restart with a new key set, create a fresh Supabase project instead.

## 3. Copy the connection strings

Dashboard → **Connect** (top bar) or **Project Settings → Database → Connection string**.

| Env var | Supabase tab | Port | Looks like |
|---|---|---|---|
| `DATABASE_URL` | **Transaction pooler** (Supavisor) | 6543 | `postgresql://postgres.<project-ref>:<URL-encoded-password>@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require` |
| `DIRECT_URL` | **Session pooler** (Supavisor) | 5432 | `postgresql://postgres.<project-ref>:<URL-encoded-password>@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require` |

- Use the pooler host for both. The direct host `db.<project-ref>.supabase.co` is IPv6-only on the free plan and fails from many networks.
- The pooler username is `postgres.<project-ref>` (not just `postgres`).
- URL-encode the password: `@` → `%40`, `:` → `%3A`, `/` → `%2F`, `?` → `%3F`, `#` → `%23`, `&` → `%26`. Or set a password with letters and digits only.
- `DATABASE_URL` goes into Vercel (and your local server). `DIRECT_URL` stays local (scripts and tests), in a git-ignored `.env` or shell export.
- psycopg 3 through the transaction pooler **must** use `prepare_threshold=None` (no server-side prepared statements). Session-level state (advisory locks outside transactions, `SET`, temporary tables) does not survive transaction pooling — all appends already run inside one transaction and take `pg_advisory_xact_lock`.

Quick connectivity test from your machine (needs `psycopg[binary]`):

```
python -c "import os, psycopg; c=psycopg.connect(os.environ['DIRECT_URL']); print(c.execute('select count(*) from log.entries').fetchone()); c.close()"
```

## 4. Seed the key registry

After `schema.sql` and after generating `KEYS_JSON` ([`ENV.md`](ENV.md)). **Requires P1's `scripts/gen_keys.py` and `scripts/init_registry.py`** (not written yet — see `scripts/README.md`):

```
export DIRECT_URL='postgresql://postgres.<ref>:<pw>@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require'
python scripts/gen_keys.py > /tmp/keys.json    # once; store it safely, then delete the file
export KEYS_JSON="$(cat /tmp/keys.json)"
python scripts/init_registry.py                # reads DIRECT_URL + KEYS_JSON
```

`init_registry.py` inserts the **public halves** of the log key, both witness keys and six issuer keys into `log.keys`. It refuses to continue if a `key_id` already exists with a different public key. Running it twice is harmless.

## 5. What stays unused (and why)

| Supabase feature | Status | Note |
|---|---|---|
| Data API (PostgREST) | Not used | Schemas `log`, `issuer`, `witness` are not in the exposed schema list; RLS with no policies + revoked grants. You may disable the Data API in Project Settings. |
| Auth | Not used | One shared console token (prototype). |
| Storage | Not used | PDFs live in `issuer.records.final_pdf`. |
| Realtime / Edge Functions | Not used | — |
| `anon` / `service_role` API keys | Not used anywhere | Do not put them in frontend code, env vars of the frontend, or the repo. The function uses `DATABASE_URL` only. |

## 6. Free-plan notes for the evaluation window

- **Pausing**: a free project pauses after about a week without database activity. An open browser tab on `/monitor/` polls `/v1/status` every 10 s and keeps it awake; otherwise open the monitor or hit `/healthz` once a day before and during 1–5 Jan. For zero worry, upgrade to Pro for the month.
- **Backups**: free plan has none (or limited). All data is synthetic and re-seedable; the real artefacts are `KEYS_JSON` (keep it safe) and the code.
- **Size**: 1 lakh entries + nodes is tens of MB, well below the 500 MB free limit.
- **Connections**: the pooler handles many short-lived function connections; each request opens one and closes it promptly.

## 7. Key lifecycle in the database

`log.keys.status` is the public registry status (`active` / `retired` / `revoked`) plus `revoked_at`. The private half stays in `KEYS_JSON`. To revoke an issuer key (product feature; see `RUNBOOK.md` → "Key lifecycle"):

```sql
update log.keys set status = 'revoked', revoked_at = now()
 where key_id = 'SDO-HAVELI';
```

Nothing else changes: old entries stay valid, new submissions with that key are refused (`ISSUER_KEY_REVOKED`), `/v1/keys` publishes the change, and the verifier shows `ISSUER_KEY_REVOKED` only for records whose printed issue date is after `revoked_at`. `scripts/revoke_key.py <key_id>` (P1) wraps this.

-- =====================================================================
-- Bharat Log — Supabase Postgres schema (contract v1)
-- Run once, as the project owner, in the Supabase SQL editor or with psql.
-- Target: PostgreSQL 15+. Safe to re-run on an empty project; not a migration tool.
--
-- Access model:
--   * All tables live in non-exposed schemas: log, issuer, witness.
--   * anon / authenticated are revoked and RLS is enabled with no policies.
--   * Only the FastAPI server (connecting as the owner role via DATABASE_URL)
--     reads or writes. The public never talks to PostgREST.
-- =====================================================================

create schema if not exists log;
create schema if not exists issuer;
create schema if not exists witness;

revoke all on schema log, issuer, witness from public;

-- =====================================================================
-- log schema — public, hash-only, append-only
-- =====================================================================

-- Key registry (public halves only; private keys live in the KEYS_JSON env var).
create table if not exists log.keys (
  key_id       text primary key,
  role         text not null check (role in ('log', 'witness', 'issuer')),
  alg          text not null check (alg in ('ML-DSA-44', 'ES256')),
  public_key   text not null,          -- ML-DSA-44: base64; ES256: canonical JWK JSON text
  display_name text,
  record_type  text,                   -- issuer keys only
  witness_id   text,                   -- witness keys only
  status       text not null default 'active' check (status in ('active', 'retired', 'revoked')),
  not_before   date not null default ((now() at time zone 'utc')::date),
  revoked_at   timestamptz,
  created_at   timestamptz not null default now(),
  check (role <> 'issuer' or record_type is not null),
  check (role <> 'witness' or witness_id is not null)
);

-- Append-only rejection used by every immutable table.
create or replace function log.reject_mutation()
returns trigger language plpgsql as $$
begin
  raise exception 'bharatlog: % on %.% is not allowed (append-only)',
    tg_op, tg_table_schema, tg_table_name using errcode = '55000';
end $$;

-- Entries: one row per leaf. idx must be exactly max+1, enforced under a lock.
create table if not exists log.entries (
  idx           bigint primary key,
  leaf_hash     bytea not null unique check (octet_length(leaf_hash) = 32),
  record_type   text not null,
  issuer_key_id text not null references log.keys(key_id),
  kind          text not null default 'issue' check (kind in ('issue', 'correction', 'revocation')),
  prev_index    bigint references log.entries(idx),
  logged_at     timestamptz not null default now(),
  check ((kind = 'issue') = (prev_index is null))
);
create unique index if not exists entries_one_successor
  on log.entries (prev_index) where prev_index is not null;

create or replace function log.enforce_next_idx()
returns trigger language plpgsql as $$
declare expected bigint;
begin
  perform pg_advisory_xact_lock(hashtext('bharatlog.log.entries'));
  select coalesce(max(idx) + 1, 0) into expected from log.entries;
  if new.idx <> expected then
    raise exception 'bharatlog: log.entries.idx must be % (got %)', expected, new.idx
      using errcode = '23514';
  end if;
  return new;
end $$;

drop trigger if exists entries_next_idx on log.entries;
create trigger entries_next_idx before insert on log.entries
  for each row execute function log.enforce_next_idx();

drop trigger if exists entries_append_only on log.entries;
create trigger entries_append_only before update or delete on log.entries
  for each row execute function log.reject_mutation();
drop trigger if exists entries_no_truncate on log.entries;
create trigger entries_no_truncate before truncate on log.entries
  for each statement execute function log.reject_mutation();

-- Live head per natural key (link_token): mutable pointer used for duplicate refusal.
create table if not exists log.heads (
  link_token   bytea primary key check (octet_length(link_token) = 32),
  record_type  text not null,
  current_idx  bigint not null references log.entries(idx),
  current_leaf bytea not null check (octet_length(current_leaf) = 32),
  version      integer not null default 1 check (version >= 1),
  updated_at   timestamptz not null default now()
);

-- Checkpoints: signed tree heads (log signature; witness cosigs are separate).
create table if not exists log.checkpoints (
  tree_size     bigint primary key check (tree_size >= 1),
  root_hash     bytea not null check (octet_length(root_hash) = 32),
  note_body     text not null,
  log_key_id    text not null references log.keys(key_id),
  log_sig       bytea not null,
  log_signed_at timestamptz not null default now()
);

drop trigger if exists checkpoints_append_only on log.checkpoints;
create trigger checkpoints_append_only before update or delete on log.checkpoints
  for each row execute function log.reject_mutation();
drop trigger if exists checkpoints_no_truncate on log.checkpoints;
create trigger checkpoints_no_truncate before truncate on log.checkpoints
  for each statement execute function log.reject_mutation();

-- Witness cosignatures attached to checkpoints (assembled at read time).
create table if not exists log.witness_cosigs (
  tree_size  bigint not null references log.checkpoints(tree_size),
  witness_id text not null,
  key_id     text not null references log.keys(key_id),
  sig        bytea not null,
  signed_at  timestamptz not null,
  primary key (tree_size, witness_id)
);

drop trigger if exists witness_cosigs_append_only on log.witness_cosigs;
create trigger witness_cosigs_append_only before update or delete on log.witness_cosigs
  for each row execute function log.reject_mutation();
drop trigger if exists witness_cosigs_no_truncate on log.witness_cosigs;
create trigger witness_cosigs_no_truncate before truncate on log.witness_cosigs
  for each statement execute function log.reject_mutation();

-- Perfect-subtree hashes for O(log n) proofs: level L, position P covers leaves
-- [P*2^L, (P+1)*2^L). Only subtrees fully inside the current tree are stored.
create table if not exists log.nodes (
  level integer not null check (level >= 0),
  pos   bigint not null check (pos >= 0),
  hash  bytea not null check (octet_length(hash) = 32),
  primary key (level, pos)
);

drop trigger if exists nodes_append_only on log.nodes;
create trigger nodes_append_only before update or delete on log.nodes
  for each row execute function log.reject_mutation();
drop trigger if exists nodes_no_truncate on log.nodes;
create trigger nodes_no_truncate before truncate on log.nodes
  for each statement execute function log.reject_mutation();

-- =====================================================================
-- issuer schema — PRIVATE: fields, salts, PDFs. Never returned by /v1/*.
-- =====================================================================

create table if not exists issuer.records (
  record_id      uuid primary key default gen_random_uuid(),
  record_type    text not null,
  issuer_key_id  text not null,
  fields         jsonb not null,
  issued_at      date not null,
  salt           bytea not null check (octet_length(salt) = 32),
  h_doc          bytea not null check (octet_length(h_doc) = 32),
  prev_leaf      bytea not null check (octet_length(prev_leaf) = 32),
  prev_index     bigint,
  link_token     bytea not null check (octet_length(link_token) = 32),
  kind           text not null default 'issue' check (kind in ('issue', 'correction', 'revocation')),
  idx            bigint not null unique references log.entries(idx),
  tree_size      bigint not null,
  leaf           bytea not null check (octet_length(leaf) = 32),
  issuer_sig     bytea not null check (octet_length(issuer_sig) = 64),
  qr             bytea not null,
  receipt_code   text not null,
  backfilled     boolean not null default false,
  final_pdf      bytea not null,
  superseded_by  uuid references issuer.records(record_id),
  created_at     timestamptz not null default now()
);
create index if not exists issuer_records_type_created on issuer.records (record_type, created_at desc);
create index if not exists issuer_records_link on issuer.records (link_token, idx);

-- =====================================================================
-- witness schema — independent witness state + refusal evidence
-- =====================================================================

create table if not exists witness.state (
  witness_id     text primary key,
  key_id         text not null references log.keys(key_id),
  last_tree_size bigint not null,
  last_root      bytea not null check (octet_length(last_root) = 32),
  last_note_body text not null,
  updated_at     timestamptz not null default now()
);

create table if not exists witness.cosigs (
  witness_id text not null,
  tree_size  bigint not null,
  key_id     text not null references log.keys(key_id),
  sig        bytea not null,
  signed_at  timestamptz not null default now(),
  primary key (witness_id, tree_size)
);

drop trigger if exists witness_cosigs_append_only on witness.cosigs;
create trigger witness_cosigs_append_only before update or delete on witness.cosigs
  for each row execute function log.reject_mutation();

create table if not exists witness.evidence (
  evidence_id             bigserial primary key,
  witness_id              text not null,
  kind                    text not null check (kind in ('FORK')),
  reason                  text not null check (reason in
                            ('root_mismatch_same_size', 'tree_size_regressed', 'consistency_failed', 'log_sig_invalid')),
  message                 text not null,
  prev_tree_size          bigint,
  prev_root               bytea,
  prev_note_body          text,
  presented_tree_size     bigint,
  presented_root          bytea,
  presented_note_body     text,
  presented_log_key_id    text,
  presented_log_sig       bytea,
  presented_log_signed_at timestamptz,
  consistency_path        jsonb,
  detected_at             timestamptz not null default now()
);
create index if not exists witness_evidence_witness on witness.evidence (witness_id, detected_at desc);

drop trigger if exists witness_evidence_append_only on witness.evidence;
create trigger witness_evidence_append_only before update or delete on witness.evidence
  for each row execute function log.reject_mutation();

-- =====================================================================
-- Row-level security and grants
-- =====================================================================

alter table log.keys            enable row level security;
alter table log.entries         enable row level security;
alter table log.heads           enable row level security;
alter table log.checkpoints     enable row level security;
alter table log.witness_cosigs  enable row level security;
alter table log.nodes           enable row level security;
alter table issuer.records      enable row level security;
alter table witness.state       enable row level security;
alter table witness.cosigs      enable row level security;
alter table witness.evidence    enable row level security;

-- No policies are created: every non-owner role is denied.
-- Revoke table/sequence privileges from Supabase's API roles if they exist.
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on schema log, issuer, witness from %I', r);
      execute format('revoke all on all tables in schema log, issuer, witness from %I', r);
      execute format('revoke all on all sequences in schema log, issuer, witness from %I', r);
    end if;
  end loop;
end $$;

revoke all on all tables in schema log, issuer, witness from public;
revoke all on all sequences in schema log, issuer, witness from public;

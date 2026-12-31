# Server frontends: Issuer Console and Public Monitor

Two static pages served from `public/issuer/` and `public/monitor/`. Vanilla HTML + CSS + ES modules, **no build step, no framework, no CDN**. Same-origin `fetch` only. All endpoints are in [`API.md`](API.md). This file is the complete UI spec — every screen, state and button.

Shared visual rules:

- Both pages use page `#FAFAF7`, surface `#FFFFFF`, border `#E4E2DB`, text `#16181D`, secondary `#5F6672`, accent `#0F5C4C`, success `#1B7F4B`, warning `#8A5A00`, and error `#B42318`.
- Prefer locally installed IBM Plex Sans for text and IBM Plex Mono for hashes, keys, sizes and timestamps, with system fallbacks. Keep fonts local; do not load Google Fonts or other external resources because these pages make same-origin requests only.
- Use 13, 14, 16, 20 and 28 px type sizes, an 8 px spacing scale, 8 px corners, thin borders and minimal decoration.
- Every page is usable at 360 px wide (single column) and at 1280 px (max-width 1100 px, centred). No horizontal scroll; long hashes wrap or truncate with a copy button.
- **No secrets in URLs, no tokens in `localStorage`.** No analytics, no external requests.
- Hash display: first 8 + `…` + last 8 chars, full value on hover (`title`) and copy button. Index shown as `#1041`.
- Status pill = coloured dot + word. Loading = skeleton rows (not spinners only). Errors = inline banner with a **Retry** button and the API's `error.message`.
- `aria-label`s on icon buttons; `<label for>` on every input; visible focus ring; live region (`aria-live="polite"`) for async result banners.
- Plain, short English copy. Say "logged", "entry", "checkpoint", "witness". No jargon not in `docs/GLOSSARY.md`.

---

# 1. Issuer Console — `/issuer/`

Audience: a department clerk (in this prototype: the presenter acting as six mock departments). It issues documents that carry a QR receipt, and corrects or revokes them. **Everything on screen is synthetic.**

Files: `public/issuer/index.html`, `style.css`, `app.js` (may split into `api.js`, `forms.js`, `records.js`, `crypto-preview.js`).

## 1.1 Token gate

Shown when no token is in `sessionStorage["bharatlog.console.token"]`.

- Centred card: title **Issuer Console**, one-line subtitle "Synthetic records only. Prototype admin access."
- Password input `Console token` + primary button **Unlock**. Enter submits.
- On submit: `GET /issuer-api/records?limit=1` with header `X-Console-Token: <value>`.
  - `200` → store token in `sessionStorage`, boot the shell.
  - `401` → inline error "That token was not accepted." Keep the field focused, clear it.
  - Network/5xx → error "Cannot reach the server." + Retry.
- While the shell is open, **any** `/issuer-api/*` call returning `401` clears the token, returns to the gate and shows "Session expired or token changed. Enter the token again."
- Header (when unlocked): right side shows tree size (e.g. `Tree: 1,042 entries`), a witness pill (`2 of 2 witnesses` green / `1 of 2` amber / `0 of 2` red, from `GET /v1/status`) and a **Lock** button (clears token, returns to gate). Poll `/v1/status` every 15 s while unlocked.

## 1.2 Shell and tabs

Top bar: **Bharat Log** · `Issuer Console` · amber chip **SYNTHETIC DATA**. Tabs: **Issue** · **Records** · **Keys**. The active tab is reflected in `location.hash` (`#issue`, `#records`, `#keys`) so refresh keeps it.

## 1.3 Issue tab

Two-column layout ≥ 1024 px (form left 7/12, result/preview right 5/12); stacked below.

### Record type picker

Six selectable cards in one row-wrapping group (`role="radiogroup"`): title + issuer code. Order = contract order: Income Certificate, Caste Certificate, Birth Certificate, 7/12 Land Extract, RTI Reply, Tender Award. Selecting one switches the form; it **resets the fields** to empty (if the form was non-empty, ask "Clear the form and switch to <type>?" — Cancel keeps the current type). Default selection: Income Certificate.

### Form

Built from `GET /v1/params` (fetch once on boot; cache in memory) — do **not** hard-code labels, patterns or enum values in the HTML.

- For the chosen type, one input per field in schema order:
  - `enum` → `<select>` with a blank placeholder + the listed values.
  - `date`, `issued_at` → `<input type="date">`; `issued_at` defaults to today's date **in IST** (`Asia/Kolkata`), label "Issued on".
  - other kinds → `<input type="text" inputmode="numeric">` for `int`/`decimal`, `autocapitalize="characters"`, `spellcheck="false"`, monospace, placeholder = the schema `example`, helper line = the rule in words (e.g. "Uppercase letters and spaces; 3–40 characters", "Exact pattern: `^M-[0-9]{1,6}$`").
  - Each field shows its schema example as the input placeholder; no separate "Example" label is needed. The **Fill sample** button fills the whole form.
- Under the heading: **Fill sample** (secondary, loads the sample values from [`RECORDS.md`](RECORDS.md) for this type, including `issued_at`) and **Clear**.
- Client validation on blur and on submit: value (after trimming outer whitespace) must match the schema rule from `/v1/params`; empty is invalid. Show the message under the field (`aria-describedby`), focus the first invalid field on submit. Never auto-uppercase or rewrite values.
- Note under the form: "The server renders the document, signs it as the mock department, logs it, and returns the receipt."

### Submit

Primary button **Issue & log record**. While in flight: disabled, label "Issuing…", and the progress card replaces the right column with these phases (single request; phases tick to done when the response arrives):

1. Validate fields
2. Render document and fingerprint it (`h_doc`)
3. Sign and append to the log
4. Collect witness cosignatures
5. Store the final PDF

On `201` → render **Result panel** (§1.4). On `409 DUPLICATE_LIVE_RECORD` → error banner at top of the form: **"This record is already live as entry #<existing_index>."** with secondary button **Open existing record** (opens Records tab, detail of `details.existing_record_id` if present, else index). On `422 INVALID_FIELDS` / other 4xx → banner with `error.message`; map `details.errors[]` entries back to fields when present. On network/5xx → banner + Retry (resubmitting is safe: the same leaf is idempotent).

### 1.4 Result panel (after a successful issue or correction)

Card, top to bottom:

- Green header: **Logged and signed** (correction: **Correction logged**; revocation: **Revocation logged**) + `Entry #1041` in large type + **Receipt code** `XXXX-XXXX` in large monospace with copy.
- Facts row: Tree size `1,042`; Logged at `DD Mon YYYY, HH:MM IST`; Issued on `DD/MM/YYYY`.
- If `backfilled` → amber callout: "**Backfilled** — issued on {issued_at}, logged today. The log proves this record is unchanged since it was logged, not since it was issued."
- Checkpoint block: root hash (short + copy), log key id, `log_sig` chip green **verified**; witness chips per `checkpoint.witnesses[]` (green "witness-a cosigned 06:15:00 UTC") and grey chips for expected witnesses from `/v1/status.witnesses` that are missing. If `checkpoint.cosigners.length < 2` → amber line "Awaiting witness cosignature" + secondary **Ask witnesses again** (`POST /v1/witness/{id}/tick` for each missing id, then re-fetch `GET /v1/checkpoint?size=<tree_size>` and update the chips).
- Actions: **Open PDF** (primary), **Download PDF**, **Print**, **Issue another** (clears form, fresh empty form of same type), and when applicable **View record** (Records tab detail).
- **Open PDF / Print** work by fetching `pdf_url` with the console token header → `Blob` (`application/pdf`) → `URL.createObjectURL`; show it in an `<iframe title="Document preview">` inside a modal (desktop) or new tab fallback; Print opens the blob URL in a new window and calls `print()` once loaded. Revoke object URLs when the modal closes. **Never** navigate directly to `pdf_url` (the browser would not send the token header).
- Prominent link under actions: "Verify with the Bharat Log verifier" → `/verify/` (opens in new tab).

### 1.5 Correction and revocation flows

Entry points: **Issue correction** / **Revoke record** buttons in the Records detail panel (only when `status === "current"`).

- **Issue correction** switches to the Issue tab in correction mode:
  - Banner above the form: "Correcting entry #<index> — <summary>. Natural-key fields are locked." + **Cancel**.
  - Record type picker hidden/disabled; fields prefilled from `record.fields`; natural-key fields (from `/v1/params.record_types[type].natural_key_fields`) are `disabled` with a lock note; other fields editable; `issued_at` defaults to today IST (blank allowed → server default).
  - Submit button **Log correction** → `POST /issuer-api/records/{record_id}/correct` with `{ "kind": "correction", "fields": {...}, "issued_at"? }`.
  - Success → Result panel "Correction logged" with `supersedes_index` line: "Supersedes entry #<n>; the earlier version now shows as superseded."
  - If the target is no longer current (`409 RECORD_NOT_CURRENT`) → banner "Entry #<n> has already been superseded by entry #<current_index>." + **Open current version**.
- **Revoke record** opens a confirmation modal: title "Revoke entry #<index>?"; body "A revocation is logged as a new, permanent entry. Copies of the old document will still verify, but will show **REVOKED**."; buttons **Cancel** / red **Revoke record**. Submit → `POST …/correct` with `{ "kind": "revocation" }` → Result panel "Revocation logged" + "Supersedes entry #<n>; it now shows as revoked."
- Backfilled check: result shows the amber backfilled callout when `backfilled === true`.

## 1.6 Records tab

Top row: search input (placeholder "Search index, number, name, village…", debounced 300 ms → `q`), Type select (All + six), Status select (All / Current / Superseded / Revoked), **Refresh** button. State in the hash query (`#records?status=current&q=…`) optional.

Table (desktop) / stacked cards (mobile ≤ 720 px):

| Column | Content |
|---|---|
| # | index, monospace |
| Type | short title (`7/12 Land Extract`) |
| Summary | `summary` from API |
| Issued | `issued_at` DD/MM/YYYY + amber **Backfilled** chip when true |
| Logged | `logged_at` as DD Mon, HH:MM IST |
| Status | pill: current (green) / superseded (amber) / revoked (red); plus chip `Correction` / `Revocation` if `kind !== "issue"` |
| — | **PDF** icon-button (blob flow above) |

- Empty state: "No records yet. Issue the first one from the Issue tab." (or "No records match these filters." when filtered). Do not show the records table header when there are no rows. Show loading feedback before the first result; on failure, provide a plain message and Retry, retaining the last successful results.
- Clicking a row (not the PDF button) opens the **Detail drawer** (right-side sheet 420 px on desktop, full-screen sheet on mobile; closes with ×, Esc or backdrop): summary header with status pill; Fields table (labels from `/v1/params`, values monospace); **Chain** timeline oldest → newest: each version shows `#index`, kind, issued date, logged date-time, status pill, leaf (short + copy), and is clickable to switch the drawer to that record; Receipt code + QR payload size; Leaf / prev leaf; buttons **Open PDF**, **Download PDF**, and (if current) **Issue correction** / **Revoke record**. Data from `GET /issuer-api/records/{record_id}`.
- If a correction/revocation was just made, refresh the list and keep the new record at the top.

## 1.7 Keys tab

Read-only reference, from `GET /v1/keys`: tables with column headings for issuer keys (key id, record type title, display name, alg `ES256`, status pill, not before, revoked at) then log and witness keys (ML-DSA-44). A group with no keys shows a clear empty state instead of a table header. One line of explanation: "These public keys are what the verifier trusts. Private keys live only in the server environment (`KEYS_JSON`)." No controls.

---

# 2. Public Monitor — `/monitor/`

Audience: anyone. No token. It shows the log's head, both witnesses, and lets a visitor check consistency and browse public metadata. **It verifies signatures in the browser** — ML-DSA-44 with a vendored `@noble/post-quantum` bundle (`public/monitor/vendor/noble-mldsa.js`, built with the exact commands in [`../verifier/README.md`](../verifier/README.md) §"Vendored libraries"; import it with `import { ml_dsa44 } from "./vendor/noble-mldsa.js"`) and issuer keys with WebCrypto. Never trust a badge the server printed.

Files: `public/monitor/index.html`, `style.css`, `app.js` (+ `verify.js` for browser-side check functions, `api.js`).

Header: **Bharat Log** · `Public Monitor`; right: origin (from `/v1/params`), server time (from last `/v1/status.server_time`), auto-refresh toggle (on by default, 10 s) + **Refresh now**. Deep links: `/monitor/?index=1`, `/monitor/?view=entry-1`. Display order: status summary, alerts, witnesses, entries, consistency check, key registry and help.

Boot sequence: `GET /v1/params`, `GET /v1/keys`, `GET /v1/status` in parallel; then `GET /v1/checkpoint` (latest, full), `GET /v1/entries?limit=20`, and `GET /v1/checkpoints?since_size=S&limit=200`. Poll `/v1/status` (and, when `tree_size` changed, checkpoint + entries page 1) every 10 s while auto-refresh is on. On fetch failure: keep last data, show an amber stale-data message with Retry, and retry with backoff (max 30 s).

## 2.1 Alert banner (only when `status.alerts.length > 0`)

Red banner at the very top, above the head card: **"Witness refusal recorded"** + count; first alert text (`message`), witness id, detected time (UTC) and a **View evidence** button scrolling to §2.3. Multiple alerts: list up to 3, "+N more". Never hide this behind a tab.

## 2.2 Status summary

- Four measured facts from the API / browser verification: log size, root hash, last checkpoint time and count of valid witness signatures. Never use placeholder or inferred values as data.
- Root hash is shortened in the middle; **Copy** copies the full hash.
- **Log signature** row: `log_key_id`, chip: green **Signature valid** or red **Signature invalid** — computed in the browser: `ml_dsa44.verify(base64(log_sig), utf8(note_body), base64(log_public_key))` plus `note_body` must equal `<origin>\n<tree_size>\n<b64(root)>\n`. Show a skeleton while checking.
- **Witness cosignatures** row: for each witness in `/v1/keys.witness_keys` (order witness-a, witness-b): chip showing id + `cosigned HH:MM:SS UTC` + green **valid** / red **INVALID** (verify each signature over the same `note_body` with its witness key) or grey **missing**. Summary line: "2 of 2 witnesses cosigned — threshold met (needs 1)."
- **Note body** collapsible (`<details>`): the three lines verbatim + **Copy** button (what an external verifier would sign/check).
- Headline source: latest assembled checkpoint (`GET /v1/checkpoint`). If it has no valid signature show a red strip "Latest checkpoint could not be verified in this browser."

## 2.3 Witnesses section

Two cards side by side (stacked mobile). Per witness from `/v1/status.witnesses` + `/v1/keys.witness_keys`:

- Name `witness-a`, key id, status pill: **in sync** (green, `lag = 0` and no evidence), **behind** (amber, `lag > 0`), **refused** (red, `evidence_count > 0`).
- Last cosigned: `size`, root (short + copy), time UTC (`last_cosigned_at`); or "Never cosigned".
- Lag: `tree_size − last_cosigned_size`.
- **Tick now** button → `POST /v1/witness/{id}/tick`; show transient result line from the response (`cosigned at size N` green / `already cosigned` neutral / `refused: <reason>` red) then refresh status.
- If this witness has evidence: expandable **Evidence** list (`GET /v1/witness/{id}/evidence`): each item shows `reason`, `message`, `detected_at`, a two-column diff **Previous cosigned** (`tree_size`, `root_hash`, `note_body`) vs **Presented** (`tree_size`, `root_hash`, `note_body`, `log_key_id`, `log_signed_at`, signature short), and `consistency_path` hashes when present. Label: "Permanent refusal record".

## 2.4 Consistency checker

Card "Check that history only grew".

- Two inputs: **From size** and **To size** (number inputs; `<datalist>` of checkpoint sizes loaded from `GET /v1/checkpoints?since_size=0&limit=200` — if `has_more`, add a hint "showing latest 200 checkpoint sizes; type any older checkpoint size"). Defaults: from = latest checkpoint below the head if one exists, else head; to = head size. Swap button.
- **Check** → `GET /v1/consistency?from=A&to=B`; then verify **in the browser** with the contract algorithm (`verify_consistency` in `verify.js`, SHA-256 via `crypto.subtle`) against `root_from` / `root_to`, and also check `root_to` equals the known checkpoint root at size B from `/v1/checkpoint?size=B` (if that returns 404 in the first 200, fetch it).
- Result: green **"Consistent: the tree at size B contains the tree at size A."** with path length and shortened, copyable hashes (expandable); errors use plain English with **Retry**. A==B verifies the API roots and empty proof.
- Explain in one grey line: "A consistency proof shows the older tree is a prefix of the newer one: nothing was removed or rewritten in between."

## 2.5 Entries section (displayed before consistency)

- Toolbar: **Index lookup** (number input + **Go**; invalid/out-of-range → inline "No entry at index N") and pager **Newer** / **Older** with range label "Entries 1022–1041 of 1,042".
- Data: `GET /v1/entries?before=<N>&limit=20` (initial `before` omitted). **Older** sets `before = last entry index`; **Newer** goes back through the stored page stack (or `before = first index + 20`). **Go** loads `before = index + 1`, then highlights the first row (`?index=1` deep link). Newest entry first.
- Responsive table columns: `#index`, record type, issuer key, logged time, kind, status and details. Long hashes are shortened in the middle with a copy control. Rows never expose private fields.
- Empty state when tree size is 0: "The log is empty."

## 2.6 Key registry tabs

Three tabs from the same `/v1/keys` response:

- **Log keys**: key id, alg, status pill, not before, revoked at, public key (short + copy).
- **Witness keys**: witness id, key id, alg, status, not before, revoked at, public key (short + copy).
- **Issuer keys**: key id, record type, display name, alg, status (`active` green / `retired` neutral / `revoked` red), not before, revoked at, public key (JWK x/y short + copy).
- Tabs support keyboard navigation. A table header is only rendered when that key group has rows; otherwise show a clear empty state.
- Footnote: "Checkpoint signatures use ML-DSA-44 (post-quantum). Record signatures use ECDSA P-256. Verification happens in your browser."

## 2.7 "How to read this page" footer

Short definitions: checkpoint = signed statement of size + root; witness = an independent check that new entries extend the earlier log; consistency proof = evidence that an older log is a prefix of a newer one; verified = unchanged since logged, not proof the contents are true. Links: `/verify/` (verifier app) and `/` (home).

## 2.8 States checklist (both pages)

- [ ] Each data section has loading skeleton, empty, retryable error and stale-data states; never show an empty table header.
- [ ] API errors use plain English; do not show raw JavaScript exceptions.
- [ ] No alerts → alerts section hidden; no evidence → clear empty state.
- [ ] A stale-data strip with Retry appears after poll failures; retain the last successful data.
- [ ] Auto-refresh pauses when the tab is hidden (`document.visibilityState`) and resumes on focus; never resets open `<details>`, pager position or the consistency result.
- [ ] All timestamps rendered from UTC in the viewer's locale for "logged/signed/detected" and explicitly labelled `UTC` inside technical blocks; dates (`issued_at`) are shown as DD/MM/YYYY without timezone conversion.
- [ ] Both pages work with keyboard only; focus moves to the result heading after issue.
- [ ] No console errors; no requests to any origin other than the page's own; no inline event handlers (CSP-friendly).

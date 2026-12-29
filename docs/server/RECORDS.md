# Records: six synthetic Indian documents

How the issuer console turns a record type + canonical fields into the two PDFs the system needs. Canonical schemas are in [`../CONTRACT.md`](../CONTRACT.md) §2; this file defines how they look on paper and how `h_doc` is computed.

**Synthetic only.** Every page carries the band `SYNTHETIC — DEMO RECORD · NOT A GOVERNMENT DOCUMENT`. Do **not** reproduce the State Emblem of India, real government logos, real officer names, real signatures or real certificate numbers. Use `(mock)` after department names.

## Two PDFs per issuance

| PDF | Contents | Hashed? |
|---|---|---|
| **Body PDF** | Everything below **except** the QR image, receipt code and `Logged:` line inside the reserved receipt panel. The panel border is drawn; its interior is empty. | **Yes** — `h_doc = SHA-256(body PDF bytes)` |
| **Final PDF** | Body PDF with the QR image, `Receipt code: XXXX-XXXX` and `Logged: DD/MM/YYYY` drawn into the reserved panel; stored in `issuer.records.final_pdf`; served by `GET /issuer-api/records/{id}/pdf`. | Never |

Why: the QR contains a proof whose root depends on the leaf, which depends on `h_doc`. Hashing the body first breaks the cycle. The verifier never hashes a PDF; `h_doc` travels in the QR as an opaque 32-byte value.

**Deterministic body rendering is mandatory.** Same inputs → byte-identical body PDF. Use `reportlab` with `invariant=1` (or fixed `/CreationDate`), fixed metadata (`Title`, `Author="Bharat Log (mock)"`, `Subject`, fixed `Creator`/`Producer`), built-in `Helvetica`/`Helvetica-Bold`, no external images or fonts, no random IDs. Test: render twice, compare SHA-256.

## Page layout (A4 portrait, 595 × 842 pt)

```
┌──────────────────────────────────────────────────────────────┐
│  SYNTHETIC — DEMO RECORD · NOT A GOVERNMENT DOCUMENT         │  black band, white text, 8 pt
│                                                              │
│  Government of Maharashtra (mock)                            │  10 pt
│  <Department line>                                           │  9 pt muted
│                                                              │
│  <DOCUMENT TITLE>                                            │  18 pt bold
│  [CORRECTED VERSION]  or  [REVOKED]  ribbon if applicable    │  amber / red
│  ─────────────────────────────────────────────────────────   │
│                                                              │
│  <body: fields laid out like the real document>              │  see per-type templates
│  <2–4 lines of prose>                                        │
│                                                              │
│  Issued on: DD/MM/YYYY          Issuing authority: <name>    │
│                                                              │
│ ┌─ VERIFICATION BLOCK ─────────────────────────┬───────────┐ │
│ │ Enter these values in the Bharat Log verifier │  ░░░░░░░  │ │  QR frame 34 × 34 mm
│ │ app exactly as printed.                        │  ░ QR ░░  │ │  (border in body; QR only in final)
│ │                                                 │  ░░░░░░░  │ │
│ │ Record type   : 7/12 Land Extract               │           │ │
│ │ Issuer code   : REV-HAVELI                      │ Receipt   │ │  final only:
│ │ Issued on     : 2027-01-14                      │ code:     │ │  Receipt code: WQAC-SE31
│ │ Extract no.   : DEMO-712-2027-000117            │ WQAC-SE31 │ │  Logged: 14/01/2027
│ │ Village       : BANER                           │           │ │
│ │ ...one row per canonical field, schema order... │           │ │
│ └────────────────────────────────────────────────┴───────────┘ │
│  Synthetic record generated for the Bharat Log prototype —   │  7 pt muted footer
│  contains no real personal data. Key REV-HAVELI.       1 / 1  │
└──────────────────────────────────────────────────────────────┘
```

**Verification Block rules (normative):**

1. Heading: `VERIFICATION BLOCK`; sub-line: `Enter these values in the Bharat Log verifier app exactly as printed.`
2. Values are the **canonical values verbatim**: `Record type` = the `title` from CONTRACT §2; `Issuer code` = `issuer_key_id`; `Issued on` = `issued_at`; then every field, in schema order, labelled with its `label` and printed in a monospace font (Courier) so `0/O`, `1/I`, `-` are unambiguous. Dates `YYYY-MM-DD`, amounts as plain integers, names uppercase, no commas in numbers.
3. The body prose may use pretty formatting (DD/MM/YYYY, ₹1,20,000, title case). **Only the Verification Block is typed into the verifier.** State this in the block sub-line and in the console preview.
4. The receipt panel is 38 mm wide on the right: QR frame 34 × 34 mm, then `Receipt code: XXXX-XXXX` and (final only) `Logged: DD/MM/YYYY`. In the body PDF the frame is empty; the labels are omitted.
5. Row order in the block is fixed: Record type, Issuer code, Issued on, then the fields **in schema order** (the order of the field tables in CONTRACT §2 — not alphabetical). The verifier form uses the same order.

## Department lines, titles, sample values

Canonical samples are the same as `docs/fixtures/v1/fixtures.json` (record 0–3). Two more samples exist for console "Fill sample".

| record_type | Department line | Title | Sample fields (Verification Block) |
|---|---|---|---|
| `income_certificate` | Office of the Tehsildar, Haveli (mock) | INCOME CERTIFICATE | certificate_no `DEMO-INC-2026-004213` · application_no `DEMO-SRN-884210` · applicant_name `RAMESH K JADHAV` · annual_income_inr `120000` · financial_year `2026-27` · purpose `SCHOLARSHIP` · issued_at `2027-01-02` |
| `caste_certificate` | Office of the Sub-Divisional Officer, Haveli (mock) | CASTE CERTIFICATE | certificate_no `DEMO-CAS-2026-001187` · application_no `DEMO-SRN-771204` · applicant_name `ANITA S KALE` · category `OBC` · purpose `EDUCATION` · issued_at `2027-01-03` |
| `birth_certificate` | Pune Municipal Corporation (mock) — Birth & Death Registrar | BIRTH CERTIFICATE | certificate_no `DEMO-BRT-2026-000981` · registration_no `DEMO-REG-2026-04417` · child_name `AARAV R DESHMUKH` · date_of_birth `2024-08-14` · sex `M` · place_of_birth `PUNE` · issued_at `2027-01-04` |
| `land_extract_7_12` | Office of the Talathi, Haveli (mock) — Revenue Department | RECORD OF RIGHTS (7/12 EXTRACT) | extract_no `DEMO-712-2027-000117` · village `BANER` · gat_no `117` · hissa `2` · area_hectare `0.40` · holder_name `SUNITA R PATIL` · mutation_no `M-42` · mutation_date `2026-11-12` · issued_at `2027-01-14` |
| `rti_reply` | Public Works Department, Pune (mock) — CPIO | REPLY TO RIGHT TO INFORMATION APPLICATION | registration_no `DEMO-RTI-2026-00417` · public_authority `PWD PUNE` · cpio_designation `DESK OFFICER` · reply_date `2026-12-20` · pages `2` · sections_invoked `NONE` · subject `ROAD REPAIRS 2025-26` · issued_at `2026-12-20` |
| `tender_award` | Irrigation Department, Pune (mock) | TENDER AWARD NOTICE | tender_no `DEMO-TND-2026-0031` · work_name `CANAL LINING KM 12-15` · awardee `SAHYADRI INFRA PVT LTD` · award_value_inr `4820000` · award_date `2026-12-18` · authority `IRRIGATION DEPT PUNE` · issued_at `2026-12-18` |

### Body templates (pretty prose; not hashed; keep to one page)

- **Income certificate** — `This is to certify that <Applicant Name> is a resident of <district> and that the annual income of the applicant for the financial year <FY> is ₹<income with Indian grouping>. This certificate is issued for the purpose of <purpose>.` Table: Certificate no., Application no., Applicant, Annual income, Financial year, Purpose. Validity line: `Valid for one year from the date of issue.`
- **Caste certificate** — `This is to certify that <Applicant Name> belongs to the <category> category.` Table: Certificate no., Application no., Applicant, Category, Purpose. `No expiry.`
- **Birth certificate** — `This is to certify that the birth of <Child Name> was registered on <registration date>.` Table: Certificate no., Registration no., Child name, Date of birth (pretty DD/MM/YYYY), Sex (M → Male / F → Female), Place of birth.
- **7/12 extract** — Village / taluka / district heading, then a two-column table: Gat no. & Hissa, Area, Holder, Occupancy class (`OCCUPANT CLASS I`), Mutation no. & date, Other rights (`NIL`). Land record lines are fixed body text: `Village BANER · Taluka HAVELI · District PUNE`. Note: `Digitally signed extract (mock). Valid for all legal and government purposes in this prototype only.`
- **RTI reply** — `Reply of the Central/State Public Information Officer to application no. <Registration no.>` Table: Registration no., Public authority, CPIO, Reply date, Pages, Sections invoked, Subject. Two lines: `The information sought is furnished in the attached annexure.` / `No fee is payable for this reply in the prototype.`
- **Tender award** — `Award of contract for <Work name>.` Table: Tender no., Work, Awardee, Award value (₹ with Indian grouping), Award date, Awarding authority.

Every body block ends with `Issued on: DD/MM/YYYY` (pretty) and the department line from the table. The Verification Block below it always shows canonical values.

## Corrections and revocations

A correction or revocation is a **new record** of the same `record_type` and `issuer_key_id`, submitted with `kind` and `prev_leaf` = predecessor's leaf.

| kind | Fields | Document |
|---|---|---|
| `correction` | Full field set; natural-key fields identical to predecessor; other fields may change | Normal body with amber ribbon `CORRECTED VERSION` under the title; footer line `Supersedes an earlier version; this is the current version.` Verification Block shows the new canonical values. |
| `revocation` | Copied from predecessor (request body carries no fields) | Red ribbon `REVOKED`; body text: `The record described below is revoked with effect from <issued date>. Any earlier copy of this record is no longer current.` Same Verification Block values as the original (so the QR binds the revocation to the same identity). |

Sample land correction (fixture record 3, supersedes record 1): `holder_name` `SUNITA RAJESH PATIL`, `mutation_no` `M-43`, `mutation_date` `2026-12-20`, issued_at `2027-01-20`; everything else identical.

Rules enforced by the console/API:

- Natural-key fields (CONTRACT §3) are locked on correction (`422 NATURAL_KEY_IMMUTABLE`).
- Only the **current** entry of a chain can be corrected or revoked (`409 RECORD_NOT_CURRENT`); a successor is always a new index with its own receipt.
- The predecessor's document is never re-rendered or edited.

## Rendering checklist (P1)

- [ ] A4; Helvetica; text fits one page for the longest sample (7/12, 11 block rows + QR panel).
- [ ] Synthetic band on every page; `(mock)` in department lines.
- [ ] Verification Block prints canonical values verbatim in schema order, Courier 9–10 pt, labels 8 pt.
- [ ] QR: byte mode, error correction **M**, generated by `segno` from the `qr_b64` bytes; modules ≥ 0.6 mm (34 mm frame holds version ≤ 25 comfortably; a 747-byte QR is version ~22 at M — verify printed size, widen frame to 38 mm if needed).
- [ ] Body PDF deterministic: fixed metadata, `invariant=1`; test renders twice and compares sha256.
- [ ] `h_doc` returned by the renderer is `SHA-256(body bytes)`; never recomputed from the final PDF.
- [ ] Final PDF = body + QR + `Receipt code: XXXX-XXXX` + `Logged: DD/MM/YYYY` (IST) inside the frame; footer key id matches `issuer_key_id`.
- [ ] Return the body bytes only to the hashing code, never to the client; store only final PDF.

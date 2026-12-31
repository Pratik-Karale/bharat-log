"""Regenerate the record PDFs used by the verifier PDF-reader tests.

Uses only synthetic fixture data (docs/fixtures/v1/fixtures.json). Run from
the repository root with the project virtualenv:

    .venv/bin/python verifier-tests/make_pdf_fixtures.py
"""

import base64
import json
import sys
from datetime import date, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from server.pdf import render_body_pdf, render_final_pdf  # noqa: E402
OUT = ROOT / "verifier-tests" / "fixtures"
FIXTURES = json.loads((ROOT / "docs" / "fixtures" / "v1" / "fixtures.json").read_text())
RECEIPTS = FIXTURES["receipts"]
RECORDS = FIXTURES["records"]

SHAPES = {
    "income_certificate": {
        "issuer_key_id": "TEH-HAVELI",
        "issued_at": "2027-01-02",
        "fields": {
            "certificate_no": "DEMO-INC-2026-004213",
            "application_no": "DEMO-SRN-884210",
            "applicant_name": "RAMESH K JADHAV",
            "annual_income_inr": "120000",
            "financial_year": "2026-27",
            "purpose": "SCHOLARSHIP",
        },
    },
    "caste_certificate": {
        "issuer_key_id": "SDO-HAVELI",
        "issued_at": "2027-01-05",
        "fields": {
            "certificate_no": "DEMO-CAS-2026-001187",
            "application_no": "DEMO-SRN-771204",
            "applicant_name": "ANITA S KALE",
            "category": "OBC",
            "purpose": "EDUCATION",
        },
    },
    "birth_certificate": {
        "issuer_key_id": "PMC-BIRTH",
        "issued_at": "2027-01-08",
        "fields": {
            "certificate_no": "DEMO-BRT-2026-000981",
            "registration_no": "DEMO-REG-2026-04417",
            "child_name": "AARAV R DESHMUKH",
            "date_of_birth": "2024-08-14",
            "sex": "M",
            "place_of_birth": "PUNE",
        },
    },
    "rti_reply": {
        "issuer_key_id": "PWD-CPIO",
        "issued_at": "2026-12-20",
        "fields": {
            "registration_no": "DEMO-RTI-2026-00417",
            "public_authority": "PWD PUNE",
            "cpio_designation": "DESK OFFICER",
            "reply_date": "2026-12-20",
            "pages": "2",
            "sections_invoked": "NONE",
            "subject": "ROAD REPAIRS 2025-26",
        },
    },
    "tender_award": {
        "issuer_key_id": "IRD-TENDER",
        "issued_at": "2026-12-18",
        "fields": {
            "tender_no": "DEMO-TND-2026-0031",
            "work_name": "CANAL LINING KM 12-15",
            "awardee": "SAHYADRI INFRA PVT LTD",
            "award_value_inr": "4820000",
            "award_date": "2026-12-18",
            "authority": "IRRIGATION DEPT PUNE",
        },
    },
}


def parse_logged(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def final_pdf(record_type, issuer_key_id, issued_at, fields, receipt_label, logged_at):
    receipt = RECEIPTS[receipt_label]
    return render_final_pdf(
        record_type,
        issuer_key_id,
        date.fromisoformat(issued_at),
        fields,
        "issue",
        base64.b64decode(receipt["qr_b64"]),
        receipt["receipt_code"],
        parse_logged(logged_at),
    )


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    entries = []

    def add(name, pdf, **meta):
        (OUT / name).write_bytes(pdf)
        entries.append({"file": name, **meta})

    # Real fixture receipts + matching fixture records: the reader must parse
    # these into a VERIFIED verdict against the fixture cache.
    for name, index, label in (
        ("land-r1.pdf", 1, "R1_idx1_at_3"),
        ("land-r3.pdf", 3, "R3_idx3_at_4"),
    ):
        rec = RECORDS[index]
        add(
            name,
            final_pdf(
                rec["record_type"],
                rec["issuer_key_id"],
                rec["issued_at"],
                rec["fields"],
                label,
                rec["logged_at"],
            ),
            kind="final",
            receipt=label,
            verdict="VERIFIED",
            expected={
                "record_type": rec["record_type"],
                "issued_at": rec["issued_at"],
                "fields": rec["fields"],
            },
        )

    # Same receipt as land-r1.pdf but printed income-certificate values: the
    # auto-filled form must fail verification (ALTERED / ISSUER_SIG_INVALID).
    tampered = SHAPES["income_certificate"]
    add(
        "tampered-income.pdf",
        final_pdf(
            "income_certificate",
            tampered["issuer_key_id"],
            tampered["issued_at"],
            tampered["fields"],
            "R1_idx1_at_3",
            RECORDS[1]["logged_at"],
        ),
        kind="final",
        receipt="R1_idx1_at_3",
        verdict="ALTERED",
        expected={
            "record_type": "income_certificate",
            "issued_at": tampered["issued_at"],
            "fields": tampered["fields"],
        },
    )

    # Field-extraction coverage for the other record types (receipt is planted
    # only so the reader has a valid QR to decode).
    for record_type, shape in SHAPES.items():
        add(
            "shape-" + record_type + ".pdf",
            final_pdf(
                record_type,
                shape["issuer_key_id"],
                shape["issued_at"],
                shape["fields"],
                "R1_idx1_at_3",
                RECORDS[1]["logged_at"],
            ),
            kind="shape",
            receipt="R1_idx1_at_3",
            expected={
                "record_type": record_type,
                "issued_at": shape["issued_at"],
                "fields": shape["fields"],
            },
        )

    # Body-only PDF: no QR and no Verification Block.
    add(
        "no-qr.pdf",
        render_body_pdf(
            "land_extract_7_12",
            "REV-HAVELI",
            date.fromisoformat(RECORDS[1]["issued_at"]),
            RECORDS[1]["fields"],
        ),
        kind="body",
        receipt=None,
        expected={
            "record_type": "land_extract_7_12",
            "issued_at": RECORDS[1]["issued_at"],
            "fields": RECORDS[1]["fields"],
        },
    )

    (OUT / "manifest.json").write_text(json.dumps(entries, indent=2) + "\n")
    for entry in entries:
        size = (OUT / entry["file"]).stat().st_size
        print(f"{entry['file']:<28} {size:>7} bytes  {entry['kind']}")


if __name__ == "__main__":
    main()

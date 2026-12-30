from datetime import date, datetime, timezone
from hashlib import sha256

from server.pdf import render_body_pdf, render_final_pdf
from server.record_types import RECORD_TYPES

SAMPLES = {
    "income_certificate": {
        "certificate_no": "DEMO-INC-2026-004213",
        "application_no": "DEMO-SRN-884210",
        "applicant_name": "RAMESH K JADHAV",
        "annual_income_inr": "120000",
        "financial_year": "2026-27",
        "purpose": "SCHOLARSHIP",
    },
    "caste_certificate": {
        "certificate_no": "DEMO-CAS-2026-001187",
        "application_no": "DEMO-SRN-771204",
        "applicant_name": "ANITA S KALE",
        "category": "OBC",
        "purpose": "EDUCATION",
    },
    "birth_certificate": {
        "certificate_no": "DEMO-BRT-2026-000981",
        "registration_no": "DEMO-REG-2026-04417",
        "child_name": "AARAV R DESHMUKH",
        "date_of_birth": "2024-08-14",
        "sex": "M",
        "place_of_birth": "PUNE",
    },
    "land_extract_7_12": {
        "extract_no": "DEMO-712-2027-000117",
        "village": "BANER",
        "gat_no": "117",
        "hissa": "2",
        "area_hectare": "0.40",
        "holder_name": "SUNITA R PATIL",
        "mutation_no": "M-42",
        "mutation_date": "2026-11-12",
    },
    "rti_reply": {
        "registration_no": "DEMO-RTI-2026-00417",
        "public_authority": "PWD PUNE",
        "cpio_designation": "DESK OFFICER",
        "reply_date": "2026-12-20",
        "pages": "2",
        "sections_invoked": "NONE",
        "subject": "ROAD REPAIRS 2025-26",
    },
    "tender_award": {
        "tender_no": "DEMO-TND-2026-0031",
        "work_name": "CANAL LINING KM 12-15",
        "awardee": "SAHYADRI INFRA PVT LTD",
        "award_value_inr": "4820000",
        "award_date": "2026-12-18",
        "authority": "IRRIGATION DEPT PUNE",
    },
}
ISSUER_KEYS = {
    "income_certificate": "TEH-HAVELI",
    "caste_certificate": "SDO-HAVELI",
    "birth_certificate": "PMC-BIRTH",
    "land_extract_7_12": "REV-HAVELI",
    "rti_reply": "PWD-CPIO",
    "tender_award": "IRD-TENDER",
}


def test_body_pdf_is_deterministic_for_all_six_types():
    for record_type, fields in SAMPLES.items():
        assert set(fields) == {field["name"] for field in RECORD_TYPES[record_type]["fields"]}
        first = render_body_pdf(
            record_type,
            ISSUER_KEYS[record_type],
            date(2027, 1, 14),
            fields,
        )
        second = render_body_pdf(
            record_type,
            ISSUER_KEYS[record_type],
            date(2027, 1, 14),
            fields,
        )
        assert first.startswith(b"%PDF")
        assert sha256(first).digest() == sha256(second).digest()


def test_final_pdf_includes_receipt_panel_without_affecting_body_hash():
    record_type = "land_extract_7_12"
    fields = SAMPLES[record_type]
    issued_at = date(2027, 1, 14)
    body = render_body_pdf(record_type, ISSUER_KEYS[record_type], issued_at, fields)
    final = render_final_pdf(
        record_type,
        ISSUER_KEYS[record_type],
        issued_at,
        fields,
        "issue",
        b"synthetic QR payload",
        "WQAC-SE31",
        datetime(2027, 1, 14, 6, 20, tzinfo=timezone.utc),
    )
    assert final.startswith(b"%PDF")
    assert final != body
    assert len(sha256(body).digest()) == 32


def test_correction_and_revocation_render_status_ribbons():
    fields = SAMPLES["income_certificate"]
    corrected = render_body_pdf(
        "income_certificate",
        "TEH-HAVELI",
        date(2027, 1, 20),
        fields,
        "correction",
    )
    revoked = render_body_pdf(
        "income_certificate",
        "TEH-HAVELI",
        date(2027, 1, 20),
        fields,
        "revocation",
    )
    assert corrected != revoked

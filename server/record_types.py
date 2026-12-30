"""Canonical record type definitions from contract v1."""

RECORD_TYPES = {
    "income_certificate": {
        "code": 1,
        "title": "Income Certificate",
        "issuer_key_id": "TEH-HAVELI",
        "natural_key_fields": ["certificate_no"],
        "fields": [
            {"name": "certificate_no", "label": "Certificate no.", "kind": "text", "pattern": "^[A-Z0-9-]{6,32}$", "example": "DEMO-INC-2026-004213"},
            {"name": "application_no", "label": "Application no.", "kind": "text", "pattern": "^[A-Z0-9-]{6,32}$", "example": "DEMO-SRN-884210"},
            {"name": "applicant_name", "label": "Applicant name", "kind": "text", "pattern": "^[A-Z][A-Z ]{2,39}$", "example": "RAMESH K JADHAV"},
            {"name": "annual_income_inr", "label": "Annual income (INR)", "kind": "int", "pattern": "^[0-9]{1,12}$", "example": "120000"},
            {"name": "financial_year", "label": "Financial year", "kind": "text", "pattern": "^[0-9]{4}-[0-9]{2}$", "example": "2026-27"},
            {"name": "purpose", "label": "Purpose", "kind": "enum", "values": ["SCHOLARSHIP", "SCHEME", "OTHER"], "example": "SCHOLARSHIP"},
        ],
    },
    "caste_certificate": {
        "code": 2,
        "title": "Caste Certificate",
        "issuer_key_id": "SDO-HAVELI",
        "natural_key_fields": ["certificate_no"],
        "fields": [
            {"name": "certificate_no", "label": "Certificate no.", "kind": "text", "pattern": "^[A-Z0-9-]{6,32}$", "example": "DEMO-CAS-2026-001187"},
            {"name": "application_no", "label": "Application no.", "kind": "text", "pattern": "^[A-Z0-9-]{6,32}$", "example": "DEMO-SRN-771204"},
            {"name": "applicant_name", "label": "Applicant name", "kind": "text", "pattern": "^[A-Z][A-Z ]{2,39}$", "example": "ANITA S KALE"},
            {"name": "category", "label": "Category", "kind": "enum", "values": ["SC", "ST", "OBC", "VJNT", "SEBC"], "example": "OBC"},
            {"name": "purpose", "label": "Purpose", "kind": "enum", "values": ["EDUCATION", "EMPLOYMENT", "OTHER"], "example": "EDUCATION"},
        ],
    },
    "birth_certificate": {
        "code": 3,
        "title": "Birth Certificate",
        "issuer_key_id": "PMC-BIRTH",
        "natural_key_fields": ["certificate_no"],
        "fields": [
            {"name": "certificate_no", "label": "Certificate no.", "kind": "text", "pattern": "^[A-Z0-9-]{6,32}$", "example": "DEMO-BRT-2026-000981"},
            {"name": "registration_no", "label": "Registration no.", "kind": "text", "pattern": "^[A-Z0-9-]{6,32}$", "example": "DEMO-REG-2026-04417"},
            {"name": "child_name", "label": "Child name", "kind": "text", "pattern": "^[A-Z][A-Z ]{2,39}$", "example": "AARAV R DESHMUKH"},
            {"name": "date_of_birth", "label": "Date of birth", "kind": "date", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", "example": "2024-08-14"},
            {"name": "sex", "label": "Sex", "kind": "enum", "values": ["M", "F"], "example": "M"},
            {"name": "place_of_birth", "label": "Place of birth", "kind": "text", "pattern": "^[A-Z0-9][A-Z0-9 .-]{1,49}$", "example": "PUNE"},
        ],
    },
    "land_extract_7_12": {
        "code": 4,
        "title": "7/12 Land Extract",
        "issuer_key_id": "REV-HAVELI",
        "natural_key_fields": ["village", "gat_no", "hissa"],
        "fields": [
            {"name": "extract_no", "label": "Extract no.", "kind": "text", "pattern": "^[A-Z0-9-]{6,32}$", "example": "DEMO-712-2027-000117"},
            {"name": "village", "label": "Village", "kind": "text", "pattern": "^[A-Z0-9][A-Z0-9 .-]{1,49}$", "example": "BANER"},
            {"name": "gat_no", "label": "Gat no.", "kind": "int", "pattern": "^[0-9]{1,12}$", "example": "117"},
            {"name": "hissa", "label": "Hissa", "kind": "int", "pattern": "^[0-9]{1,12}$", "example": "2"},
            {"name": "area_hectare", "label": "Area (hectare)", "kind": "decimal", "pattern": "^[0-9]{1,4}\\.[0-9]{2}$", "example": "0.40"},
            {"name": "holder_name", "label": "Holder name", "kind": "text", "pattern": "^[A-Z][A-Z ]{2,39}$", "example": "SUNITA R PATIL"},
            {"name": "mutation_no", "label": "Mutation no.", "kind": "text", "pattern": "^M-[0-9]{1,6}$", "example": "M-42"},
            {"name": "mutation_date", "label": "Mutation date", "kind": "date", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", "example": "2026-11-12"},
        ],
    },
    "rti_reply": {
        "code": 5,
        "title": "RTI Reply",
        "issuer_key_id": "PWD-CPIO",
        "natural_key_fields": ["registration_no"],
        "fields": [
            {"name": "registration_no", "label": "Registration no.", "kind": "text", "pattern": "^[A-Z0-9-]{6,32}$", "example": "DEMO-RTI-2026-00417"},
            {"name": "public_authority", "label": "Public authority", "kind": "text", "pattern": "^[A-Z0-9][A-Z0-9 .-]{1,49}$", "example": "PWD PUNE"},
            {"name": "cpio_designation", "label": "CPIO designation", "kind": "text", "pattern": "^[A-Z0-9][A-Z0-9 .-]{1,49}$", "example": "DESK OFFICER"},
            {"name": "reply_date", "label": "Reply date", "kind": "date", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", "example": "2026-12-20"},
            {"name": "pages", "label": "Pages", "kind": "int", "pattern": "^[0-9]{1,12}$", "example": "2"},
            {"name": "sections_invoked", "label": "Sections invoked", "kind": "enum", "values": ["NONE", "8(1)(A)", "8(1)(D)", "8(1)(J)", "10(1)"], "example": "NONE"},
            {"name": "subject", "label": "Subject", "kind": "text", "pattern": "^[A-Z0-9][A-Z0-9 .-]{1,49}$", "example": "ROAD REPAIRS 2025-26"},
        ],
    },
    "tender_award": {
        "code": 6,
        "title": "Tender Award",
        "issuer_key_id": "IRD-TENDER",
        "natural_key_fields": ["tender_no"],
        "fields": [
            {"name": "tender_no", "label": "Tender no.", "kind": "text", "pattern": "^[A-Z0-9-]{6,32}$", "example": "DEMO-TND-2026-0031"},
            {"name": "work_name", "label": "Work name", "kind": "text", "pattern": "^[A-Z0-9][A-Z0-9 .-]{1,49}$", "example": "CANAL LINING KM 12-15"},
            {"name": "awardee", "label": "Awardee", "kind": "text", "pattern": "^[A-Z][A-Z ]{2,39}$", "example": "SAHYADRI INFRA PVT LTD"},
            {"name": "award_value_inr", "label": "Award value (INR)", "kind": "int", "pattern": "^[0-9]{1,12}$", "example": "4820000"},
            {"name": "award_date", "label": "Award date", "kind": "date", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", "example": "2026-12-18"},
            {"name": "authority", "label": "Authority", "kind": "text", "pattern": "^[A-Z0-9][A-Z0-9 .-]{1,49}$", "example": "IRRIGATION DEPT PUNE"},
        ],
    },
}


def public_record_types() -> dict:
    """Return a JSON-serializable contract schema without mutable shared lists."""
    import copy

    return copy.deepcopy(RECORD_TYPES)

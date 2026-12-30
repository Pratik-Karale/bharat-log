"""Shared validation for issuer-generated and programmatic records."""

import re
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import HTTPException

from .record_types import RECORD_TYPES

IST = ZoneInfo("Asia/Kolkata")


def _failure(code: str, message: str, status: int = 422, details: dict | None = None):
    raise HTTPException(
        status_code=status,
        detail={"code": code, "message": message, "details": details or {}},
    )


def validate_record_fields(
    record_type: object,
    issuer_key_id: object,
    issued_at: object,
    fields: object,
) -> tuple[date, dict[str, str]]:
    if not isinstance(record_type, str) or record_type not in RECORD_TYPES:
        _failure("UNKNOWN_RECORD_TYPE", "Unknown record type.")
    schema = RECORD_TYPES[record_type]
    if issuer_key_id != schema["issuer_key_id"]:
        _failure("ISSUER_KEY_MISMATCH", "Issuer key does not match record type.")

    try:
        parsed_date = date.fromisoformat(issued_at) if isinstance(issued_at, str) else None
    except ValueError:
        parsed_date = None
    if parsed_date is None or parsed_date.isoformat() != issued_at:
        _failure("INVALID_ISSUED_AT", "issued_at must be a valid YYYY-MM-DD date.")
    if parsed_date > datetime.now(IST).date() + timedelta(days=1):
        _failure("INVALID_ISSUED_AT", "issued_at cannot be more than one day in the future.")

    if not isinstance(fields, dict):
        _failure("INVALID_FIELDS", "fields must be an object.", details={"errors": []})
    normalized = {
        key: value.strip() if isinstance(value, str) else value
        for key, value in fields.items()
    }
    errors = []
    expected_names = {item["name"] for item in schema["fields"]}
    if set(normalized) != expected_names:
        errors.extend(
            {"field": name, "message": "Field is required."}
            for name in sorted(expected_names - set(normalized))
        )
        errors.extend(
            {"field": name, "message": "Field is not part of this record type."}
            for name in sorted(set(normalized) - expected_names)
        )
    for spec in schema["fields"]:
        value = normalized.get(spec["name"])
        if not isinstance(value, str):
            errors.append({"field": spec["name"], "message": "Value must be a string."})
        elif spec["kind"] == "enum":
            if value not in spec["values"]:
                errors.append({"field": spec["name"], "message": "Value is not an allowed option."})
        elif not re.fullmatch(spec["pattern"], value):
            errors.append({"field": spec["name"], "message": "Value does not match the required format."})
        elif spec["kind"] == "date":
            try:
                date.fromisoformat(value)
            except ValueError:
                errors.append({"field": spec["name"], "message": "Value is not a real calendar date."})
    if errors:
        _failure("INVALID_FIELDS", "One or more fields are invalid.", details={"errors": errors})
    return parsed_date, normalized

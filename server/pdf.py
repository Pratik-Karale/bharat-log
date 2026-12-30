"""Deterministic synthetic record PDF rendering."""

from datetime import date, datetime
from io import BytesIO
from zoneinfo import ZoneInfo

import segno
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

from .record_types import RECORD_TYPES

SYNTHETIC_BAND = "SYNTHETIC \u2014 DEMO RECORD \u00b7 NOT A GOVERNMENT DOCUMENT"
DEPARTMENTS = {
    "income_certificate": "Office of the Tehsildar, Haveli (mock)",
    "caste_certificate": "Office of the Sub-Divisional Officer, Haveli (mock)",
    "birth_certificate": "Pune Municipal Corporation (mock) \u2014 Birth & Death Registrar",
    "land_extract_7_12": "Office of the Talathi, Haveli (mock) \u2014 Revenue Department",
    "rti_reply": "Public Works Department, Pune (mock) - CPIO",
    "tender_award": "Irrigation Department, Pune (mock)",
}
TITLES = {
    "income_certificate": "INCOME CERTIFICATE",
    "caste_certificate": "CASTE CERTIFICATE",
    "birth_certificate": "BIRTH CERTIFICATE",
    "land_extract_7_12": "RECORD OF RIGHTS (7/12 EXTRACT)",
    "rti_reply": "REPLY TO RIGHT TO INFORMATION APPLICATION",
    "tender_award": "TENDER AWARD NOTICE",
}


def _date_pretty(value: date | str) -> str:
    parsed = date.fromisoformat(value) if isinstance(value, str) else value
    return parsed.strftime("%d/%m/%Y")


def _indian_grouping(value: str) -> str:
    if len(value) <= 3:
        return value
    tail = value[-3:]
    leading = value[:-3]
    groups = []
    while leading:
        groups.insert(0, leading[-2:])
        leading = leading[:-2]
    return ",".join(groups + [tail])


def _body_copy(record_type: str, fields: dict, issued_at: date) -> list[str]:
    if record_type == "income_certificate":
        return [
            f"This is to certify that {fields['applicant_name'].title()} is a resident of Pune and that the annual income of the applicant for the financial year {fields['financial_year']} is INR {_indian_grouping(fields['annual_income_inr'])}.",
            f"This certificate is issued for the purpose of {fields['purpose'].title()}.",
            "Valid for one year from the date of issue.",
        ]
    if record_type == "caste_certificate":
        return [
            f"This is to certify that {fields['applicant_name'].title()} belongs to the {fields['category']} category.",
            "No expiry.",
        ]
    if record_type == "birth_certificate":
        sex = "Male" if fields["sex"] == "M" else "Female"
        return [
            f"This is to certify that the birth of {fields['child_name'].title()} was registered on {_date_pretty(fields['date_of_birth'])}.",
            f"Sex: {sex}. Place of birth: {fields['place_of_birth'].title()}.",
        ]
    if record_type == "land_extract_7_12":
        return [
            f"Village {fields['village']} - Taluka HAVELI - District PUNE.",
            f"Occupancy class: OCCUPANT CLASS I. Other rights: NIL.",
            "Digitally signed extract (mock). Valid for all legal and government purposes in this prototype only.",
        ]
    if record_type == "rti_reply":
        return [
            f"Reply of the Central/State Public Information Officer to application no. {fields['registration_no']}.",
            "The information sought is furnished in the attached annexure.",
            "No fee is payable for this reply in the prototype.",
        ]
    if record_type == "tender_award":
        return [
            f"Award of contract for {fields['work_name']}.",
            f"Award value: INR {_indian_grouping(fields['award_value_inr'])}.",
            f"Awardee: {fields['awardee'].title()}.",
        ]
    raise ValueError(f"Unknown record type: {record_type}")


def _draw_wrapped(c, text: str, x: float, y: float, width: float, *, font="Helvetica", size=9, leading=12):
    c.setFont(font, size)
    words = text.split()
    lines = []
    current = ""
    for word in words:
        candidate = f"{current} {word}".strip()
        if c.stringWidth(candidate, font, size) <= width:
            current = candidate
        else:
            if current:
                lines.append(current)
            current = word
    if current:
        lines.append(current)
    for line in lines:
        c.drawString(x, y, line)
        y -= leading
    return y


def _render_pdf(
    record_type: str,
    issuer_key_id: str,
    issued_at: date,
    fields: dict,
    kind: str,
    qr_bytes: bytes | None,
    receipt_code: str | None,
    logged_at: datetime | None,
) -> bytes:
    if record_type not in RECORD_TYPES:
        raise ValueError("Unknown record type")
    if kind not in ("issue", "correction", "revocation"):
        raise ValueError("Unknown record kind")

    width, height = A4
    margin = 34
    output = BytesIO()
    c = canvas.Canvas(
        output,
        pagesize=A4,
        invariant=1,
        pageCompression=0,
    )
    c.setTitle(TITLES[record_type].title())
    c.setAuthor("Bharat Log (mock)")
    c.setSubject("Synthetic prototype record")
    c.setCreator("Bharat Log")
    c.setProducer("Bharat Log")

    c.setFillColor(colors.HexColor("#111827"))
    c.rect(0, height - 31, width, 31, fill=1, stroke=0)
    c.setFillColor(colors.white)
    c.setFont("Helvetica-Bold", 8)
    c.drawCentredString(width / 2, height - 20, SYNTHETIC_BAND)

    c.setFillColor(colors.HexColor("#0f172a"))
    c.setFont("Helvetica", 10)
    c.drawString(margin, height - 57, "Government of Maharashtra (mock)")
    c.setFillColor(colors.HexColor("#64748b"))
    c.setFont("Helvetica", 8.5)
    c.drawString(margin, height - 72, DEPARTMENTS[record_type])

    c.setFillColor(colors.HexColor("#0f172a"))
    c.setFont("Helvetica-Bold", 17)
    c.drawString(margin, height - 104, TITLES[record_type])
    if kind != "issue":
        ribbon = "CORRECTED VERSION" if kind == "correction" else "REVOKED"
        c.setFillColor(colors.HexColor("#b45309" if kind == "correction" else "#b91c1c"))
        c.setFont("Helvetica-Bold", 9)
        c.drawString(margin, height - 123, ribbon)

    c.setStrokeColor(colors.HexColor("#cbd5e1"))
    c.line(margin, height - 135, width - margin, height - 135)
    y = height - 157
    if kind == "revocation":
        copy = [
            f"The record described below is revoked with effect from {_date_pretty(issued_at)}.",
            "Any earlier copy of this record is no longer current.",
        ]
    else:
        copy = _body_copy(record_type, fields, issued_at)
        if kind == "correction":
            copy.append("Supersedes an earlier version; this is the current version.")
    for line in copy:
        y = _draw_wrapped(c, line, margin, y, width - 2 * margin, size=9, leading=12) - 3

    field_specs = RECORD_TYPES[record_type]["fields"]
    row_y = min(y - 8, height - 225)
    c.setFont("Helvetica-Bold", 8)
    c.setFillColor(colors.HexColor("#334155"))
    c.drawString(margin, row_y, "Record details")
    row_y -= 14
    for position, spec in enumerate(field_specs):
        if position % 2 == 0:
            c.setFillColor(colors.HexColor("#f1f5f9"))
            c.rect(margin, row_y - 4, width - 2 * margin, 14, fill=1, stroke=0)
        c.setFillColor(colors.HexColor("#475569"))
        c.setFont("Helvetica", 7.5)
        c.drawString(margin + 5, row_y, spec["label"])
        c.setFillColor(colors.HexColor("#0f172a"))
        c.setFont("Helvetica", 8)
        display = fields[spec["name"]]
        if spec["kind"] == "date":
            display = _date_pretty(display)
        elif spec["name"] in ("annual_income_inr", "award_value_inr"):
            display = f"INR {_indian_grouping(display)}"
        elif spec["name"] in ("applicant_name", "child_name", "awardee"):
            display = display.title()
        c.drawString(margin + 150, row_y, display)
        row_y -= 15

    c.setFillColor(colors.HexColor("#334155"))
    c.setFont("Helvetica", 8)
    c.drawString(margin, 365, f"Issued on: {_date_pretty(issued_at)}")
    c.drawRightString(width - margin, 365, f"Issuing authority: {issuer_key_id} (mock)")

    block_x = margin
    block_y = 63
    block_top = 350
    block_height = block_top - block_y
    receipt_width = 38 * mm
    receipt_x = width - margin - receipt_width
    c.setStrokeColor(colors.HexColor("#64748b"))
    c.rect(block_x, block_y, width - 2 * margin, block_height, fill=0, stroke=1)
    c.setFillColor(colors.HexColor("#0f172a"))
    c.setFont("Helvetica-Bold", 9)
    c.drawString(block_x + 8, block_top - 16, "VERIFICATION BLOCK")
    c.setFont("Helvetica", 7)
    c.drawString(
        block_x + 8,
        block_top - 28,
        "Enter these values in the Bharat Log verifier app exactly as printed.",
    )
    c.setFont("Helvetica-Bold", 8)
    c.drawString(block_x + 8, block_top - 43, "Record type:")
    c.drawString(block_x + 8, block_top - 56, "Issuer code:")
    c.drawString(block_x + 8, block_top - 69, "Issued on:")
    c.setFont("Courier", 9)
    c.drawString(block_x + 91, block_top - 43, RECORD_TYPES[record_type]["title"])
    c.drawString(block_x + 91, block_top - 56, issuer_key_id)
    c.drawString(block_x + 91, block_top - 69, issued_at.isoformat())
    c.setStrokeColor(colors.HexColor("#cbd5e1"))
    c.line(block_x + 8, block_top - 76, receipt_x - 6, block_top - 76)

    field_y = block_top - 90
    for spec in field_specs:
        c.setFillColor(colors.HexColor("#475569"))
        c.setFont("Helvetica", 8)
        c.drawString(block_x + 8, field_y, f"{spec['label']}:")
        c.setFillColor(colors.HexColor("#0f172a"))
        c.setFont("Courier", 9)
        c.drawString(block_x + 91, field_y, fields[spec["name"]])
        field_y -= 12

    c.setStrokeColor(colors.HexColor("#94a3b8"))
    qr_size = 34 * mm
    qr_x = receipt_x + (receipt_width - qr_size) / 2
    qr_y = block_top - qr_size - 10
    c.rect(qr_x, qr_y, qr_size, qr_size, fill=0, stroke=1)
    if qr_bytes is not None:
        qr = segno.make(qr_bytes, error="M", mode="byte", micro=False)
        image_buffer = BytesIO()
        qr.save(image_buffer, kind="png", scale=8, border=4)
        image_buffer.seek(0)
        c.drawImage(
            ImageReader(image_buffer),
            qr_x,
            qr_y,
            width=qr_size,
            height=qr_size,
            preserveAspectRatio=True,
            anchor="c",
            mask="auto",
        )
        c.setFillColor(colors.HexColor("#0f172a"))
        c.setFont("Helvetica", 6.5)
        c.drawCentredString(receipt_x + receipt_width / 2, qr_y - 12, f"Receipt code: {receipt_code}")
        if logged_at is not None:
            local_logged = logged_at.astimezone(ZoneInfo("Asia/Kolkata"))
            c.drawCentredString(
                receipt_x + receipt_width / 2,
                qr_y - 23,
                f"Logged: {local_logged.strftime('%d/%m/%Y')}",
            )

    c.setFillColor(colors.HexColor("#64748b"))
    c.setFont("Helvetica", 6.5)
    footer = f"Synthetic record generated for the Bharat Log prototype - contains no real personal data. Key {issuer_key_id}."
    c.drawString(margin, 39, footer)
    c.drawRightString(width - margin, 39, "1 / 1")
    c.showPage()
    c.save()
    return output.getvalue()


def render_body_pdf(
    record_type: str,
    issuer_key_id: str,
    issued_at: date,
    fields: dict,
    kind: str = "issue",
) -> bytes:
    return _render_pdf(record_type, issuer_key_id, issued_at, fields, kind, None, None, None)


def render_final_pdf(
    record_type: str,
    issuer_key_id: str,
    issued_at: date,
    fields: dict,
    kind: str,
    qr_bytes: bytes,
    receipt_code: str,
    logged_at: datetime,
) -> bytes:
    return _render_pdf(
        record_type,
        issuer_key_id,
        issued_at,
        fields,
        kind,
        qr_bytes,
        receipt_code,
        logged_at,
    )


def render_documents(
    record_type: str,
    issuer_key_id: str,
    issued_at: date,
    fields: dict,
    kind: str = "issue",
    qr_bytes: bytes | None = None,
    receipt_code: str | None = None,
    logged_at: datetime | None = None,
) -> tuple[bytes, bytes | None]:
    body = render_body_pdf(record_type, issuer_key_id, issued_at, fields, kind)
    if qr_bytes is None or receipt_code is None or logged_at is None:
        return body, None
    final = render_final_pdf(
        record_type, issuer_key_id, issued_at, fields, kind, qr_bytes, receipt_code, logged_at
    )
    return body, final

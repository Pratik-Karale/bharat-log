"""Postgres connection helper."""

import psycopg
from psycopg.rows import dict_row

from .config import get_settings


def connect(*, direct: bool = False) -> psycopg.Connection:
    settings = get_settings()
    database_url = (
        (settings.direct_url or settings.database_url)
        if direct
        else settings.database_url
    )
    if not database_url:
        raise RuntimeError("DATABASE_URL is not configured")
    try:
        return psycopg.connect(
            database_url,
            prepare_threshold=None,
            row_factory=dict_row,
        )
    except psycopg.ProgrammingError:
        raise RuntimeError(
            "Database connection settings are malformed; check the URL format."
        ) from None

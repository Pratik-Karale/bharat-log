"""Postgres connection helper."""

import socket
from urllib.parse import urlsplit

import psycopg
from psycopg.rows import dict_row

from .config import get_settings


def _ipv4_hostaddr(url: str) -> str | None:
    """Resolve the URL host to an IPv4 address to avoid unreachable IPv6 routes."""
    try:
        parsed = urlsplit(url)
        if parsed.scheme not in ("postgres", "postgresql") or not parsed.hostname:
            return None
        infos = socket.getaddrinfo(
            parsed.hostname, parsed.port or 5432, socket.AF_INET, socket.SOCK_STREAM
        )
    except (OSError, ValueError):
        return None
    return infos[0][4][0] if infos else None


def connect(*, direct: bool = False) -> psycopg.Connection:
    settings = get_settings()
    database_url = (
        (settings.direct_url or settings.database_url)
        if direct
        else settings.database_url
    )
    if not database_url:
        raise RuntimeError("DATABASE_URL is not configured")
    hostaddr = _ipv4_hostaddr(database_url)
    try:
        return psycopg.connect(
            database_url,
            prepare_threshold=None,
            row_factory=dict_row,
            connect_timeout=10,
            **({"hostaddr": hostaddr} if hostaddr else {}),
        )
    except psycopg.ProgrammingError:
        raise RuntimeError(
            "Database connection settings are malformed; check the URL format."
        ) from None

import psycopg
import pytest

from server import db
from server.config import Settings


def test_direct_connection_prefers_direct_url_and_falls_back_to_database_url(monkeypatch):
    seen = []

    def fake_connect(url, **kwargs):
        seen.append((url, kwargs))
        return "connection"

    monkeypatch.setattr(db.psycopg, "connect", fake_connect)
    monkeypatch.setattr(
        db,
        "get_settings",
        lambda: Settings(
            database_url="pooled-url",
            direct_url="session-url",
            keys=None,
            console_token=None,
            log_origin="test/log",
        ),
    )
    assert db.connect(direct=True) == "connection"
    assert db.connect() == "connection"
    assert [item[0] for item in seen] == ["session-url", "pooled-url"]
    assert all(item[1]["prepare_threshold"] is None for item in seen)

    monkeypatch.setattr(
        db,
        "get_settings",
        lambda: Settings(
            database_url="pooled-url",
            direct_url=None,
            keys=None,
            console_token=None,
            log_origin="test/log",
        ),
    )
    db.connect(direct=True)
    assert seen[-1][0] == "pooled-url"


def test_malformed_connection_url_error_does_not_echo_url(monkeypatch):
    secret_url = "postgresql: //user:secret@db.example.test/postgres"
    monkeypatch.setattr(
        db,
        "get_settings",
        lambda: Settings(
            database_url=secret_url,
            direct_url=None,
            keys=None,
            console_token=None,
            log_origin="test/log",
        ),
    )

    def fail_connect(*args, **kwargs):
        raise psycopg.ProgrammingError(f"invalid connection option {secret_url}")

    monkeypatch.setattr(db.psycopg, "connect", fail_connect)
    with pytest.raises(RuntimeError) as caught:
        db.connect()
    assert "secret" not in str(caught.value)
    assert secret_url not in str(caught.value)

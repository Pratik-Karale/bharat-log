"""Environment-backed application settings."""

import json
import os
from dataclasses import dataclass
from functools import lru_cache

from dotenv import load_dotenv

load_dotenv()


@dataclass(frozen=True)
class Settings:
    database_url: str | None
    direct_url: str | None
    keys: dict | None
    console_token: str | None
    log_origin: str


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    raw_keys = os.getenv("KEYS_JSON")
    try:
        keys = json.loads(raw_keys) if raw_keys else None
    except json.JSONDecodeError as exc:
        raise ValueError("KEYS_JSON must contain valid JSON") from exc
    return Settings(
        database_url=os.getenv("DATABASE_URL"),
        direct_url=os.getenv("DIRECT_URL"),
        keys=keys,
        console_token=os.getenv("CONSOLE_TOKEN"),
        log_origin=os.getenv("LOG_ORIGIN", "bharat-log.vercel.app/log"),
    )

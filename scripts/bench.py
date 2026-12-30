#!/usr/bin/env python3
"""Measure public API latency and receipt-verification primitives."""

import argparse
import json
import os
import random
import statistics
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from server.crypto import verify_inclusion
from server.qr import Receipt, encode_receipt
from server.record_types import RECORD_TYPES


def _get_json(base: str, path: str) -> dict:
    request = Request(f"{base.rstrip('/')}{path}", headers={"Accept": "application/json"})
    try:
        with urlopen(request, timeout=30) as response:
            return json.loads(response.read())
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError):
        raise RuntimeError(f"GET {path} failed.") from None


def _post_json(base: str, path: str, payload: dict, token: str) -> dict:
    body = json.dumps(payload).encode("utf-8")
    request = Request(
        f"{base.rstrip('/')}{path}",
        data=body,
        headers={
            "Accept": "application/json",
            "Content-Type": "application/json",
            "X-Console-Token": token,
        },
        method="POST",
    )
    try:
        with urlopen(request, timeout=30) as response:
            return json.loads(response.read())
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError):
        raise RuntimeError("The optional local issue benchmark failed.") from None


def _percentile(samples: list[float], percentile: float) -> float:
    ordered = sorted(samples)
    return ordered[round((len(ordered) - 1) * percentile)]


def _measure(base: str, path_factory, count: int, random_index: bool, tree_size: int):
    durations = []
    responses = []
    for _ in range(count):
        index = random.randrange(tree_size) if random_index else None
        path = path_factory(index)
        started = time.perf_counter()
        responses.append(_get_json(base, path))
        durations.append((time.perf_counter() - started) * 1000)
    return durations, responses


def benchmark(base: str, include_write_test: bool) -> list[tuple[str, str]]:
    parsed = urlparse(base)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("--base must be an absolute http(s) URL.")
    _get_json(base, "/v1/params")
    head = _get_json(base, "/v1/checkpoint")
    size = head["tree_size"]
    if size < 1:
        raise RuntimeError("Benchmark requires a non-empty log.")

    proof_durations, proofs = _measure(
        base,
        lambda index: f"/v1/proof/{index}?tree_size={size}",
        200,
        True,
        size,
    )
    path_lengths = sorted(len(item["path"]) for item in proofs)
    results = [
        (
            "B1 inclusion proof API (200 calls)",
            f"p50 {statistics.median(proof_durations):.2f} ms; p95 {_percentile(proof_durations, 0.95):.2f} ms; "
            f"p99 {_percentile(proof_durations, 0.99):.2f} ms; path length {path_lengths[0]}-{path_lengths[-1]}",
        )
    ]

    has_benchmark_checkpoints = False
    if size >= 100000:
        try:
            _get_json(base, "/v1/checkpoint?size=50000")
            _get_json(base, "/v1/checkpoint?size=100000")
            has_benchmark_checkpoints = True
        except RuntimeError:
            pass
    if has_benchmark_checkpoints:
        durations, _ = _measure(
            base,
            lambda _: "/v1/consistency?from=50000&to=100000",
            100,
            False,
            size,
        )
        results.append(("B2 consistency proof API (100 calls)", f"p95 {_percentile(durations, 0.95):.2f} ms"))
    else:
        results.append(("B2 consistency proof API", "not measured: checkpoints at 50,000 and 100,000 are required"))

    read_results = []
    read_specs = (
        ("checkpoint", "/v1/checkpoint"),
        ("entry", "/v1/entry/0"),
        ("status", "/v1/status"),
    )
    for name, path in read_specs:
        durations, _ = _measure(base, lambda _: path, 200, False, size)
        read_results.append(f"{name} p95 {_percentile(durations, 0.95):.2f} ms")
    results.append(("B3 checkpoint, entry, status reads (200 each)", "; ".join(read_results)))

    local_samples = random.choices(proofs, k=10000)
    started = time.perf_counter()
    all_valid = True
    for item in local_samples:
        all_valid = all_valid and verify_inclusion(
            bytes.fromhex(item["leaf"]),
            item["index"],
            item["tree_size"],
            [bytes.fromhex(value) for value in item["path"]],
            bytes.fromhex(item["root_hash"]),
        )
    verify_ms = (time.perf_counter() - started) * 1000 / len(local_samples)
    if not all_valid:
        raise RuntimeError("At least one sampled inclusion proof did not verify.")
    results.append(("B4 in-process proof verification (10,000 checks)", f"mean {verify_ms:.4f} ms; all verified"))

    sample_proof = proofs[0]
    raw_receipt = encode_receipt(
        Receipt(
            record_type_code=RECORD_TYPES["land_extract_7_12"]["code"],
            index=sample_proof["index"],
            tree_size=sample_proof["tree_size"],
            path=tuple(bytes.fromhex(value) for value in sample_proof["path"]),
            root_hash=bytes.fromhex(sample_proof["root_hash"]),
            salt=bytes(32),
            h_doc=bytes(32),
            prev_leaf=bytes(32),
            issuer_sig=bytes(64),
        )
    )
    results.append(("B5 maximum receipt size", f"{len(raw_receipt)} bytes for path length {len(sample_proof['path'])}"))

    if include_write_test:
        hostname = (parsed.hostname or "").lower()
        if hostname not in ("localhost", "127.0.0.1", "::1") and not hostname.endswith(".test"):
            raise ValueError("--include-write-test is restricted to localhost or a .test host.")
        token = os.getenv("CONSOLE_TOKEN")
        if not token:
            raise RuntimeError("CONSOLE_TOKEN is required for the optional write benchmark.")
        suffix = datetime.now(timezone.utc).strftime("%H%M%S%f")
        fields = {
            "certificate_no": f"DEMO-INC-BENCH-{suffix}",
            "application_no": f"DEMO-SRN-BENCH-{suffix}",
            "applicant_name": "TEST BENCHMARK USER",
            "annual_income_inr": "120000",
            "financial_year": "2026-27",
            "purpose": "OTHER",
        }
        started = time.perf_counter()
        _post_json(
            base,
            "/issuer-api/issue",
            {"record_type": "income_certificate", "fields": fields},
            token,
        )
        results.append(("B6 local issue transaction", f"{time.perf_counter() - started:.3f} s"))
    else:
        results.append(("B6 issue transaction", "not run; pass --include-write-test on a disposable local server"))
    results.append(("B8 browser verification", "not measured; the P2 verifier application is not implemented yet"))
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True, help="Base URL, for example http://localhost:8000")
    parser.add_argument(
        "--include-write-test",
        action="store_true",
        help="issue one synthetic record; restricted to localhost and .test hosts",
    )
    args = parser.parse_args()
    try:
        rows = benchmark(args.base, args.include_write_test)
    except (RuntimeError, ValueError, KeyError, TypeError):
        print("Benchmark failed; no private data or connection details were printed.", file=sys.stderr)
        raise SystemExit(1) from None
    print("| Measurement | Result |")
    print("|---|---|")
    for name, result in rows:
        print(f"| {name} | {result} |")

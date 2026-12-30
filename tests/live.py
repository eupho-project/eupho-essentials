"""Opt-in Essentials integration with a reviewed Core checkout, never a live instance."""

import argparse
import io
import os
import shutil
import socket
import subprocess
import sys
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = "eupho.essentials"
RECORDS = PACKAGE + ".records"
PROCESSING = PACKAGE + ".processing"
APPS = (RECORDS, PROCESSING)
RECORD_READ = "records.read"
READ = "processing.read"
RAW = "raw_data.read_metadata"


def prewarm(runtime, core):
    (program,) = (runtime / "packages" / PACKAGE).iterdir()
    for module in APPS:
        cache = runtime / "cache" / module
        cache.mkdir(mode=0o700, parents=True, exist_ok=True)
        # Core's install_core handles EUPHO_TEST_SEED. Reuse downloads, not its venv or PG.
        shutil.copytree(runtime / "cache" / core / "uv-cache", cache / "uv-cache", symlinks=True)
        output = subprocess.check_output(
            ["./launch", module.split(".")[-1], "--prewarm"],
            cwd=program,
            env={"TENON_MODULE_CACHE": str(cache)},
            stdin=subprocess.DEVNULL,
            timeout=300,
        )
        assert not output, "stdout is reserved for Tenon"


def check_app(client, entry, permissions, files):
    from tests.integration.app import access, page_for

    assert not entry["enabled"] and not entry["granted_permissions"]
    assert set(entry["requested_permissions"]) == set(permissions.values())
    assert {name: need["permissions"] for name, need in entry["exports"].items()} == {
        name: [permission] for name, permission in permissions.items()
    }
    entry = access(client, entry, True, [])
    assert set(entry["frontend"]) == {"default"}
    web = ROOT / "modules" / entry["id"].split(".")[-1] / "web"
    with zipfile.ZipFile(io.BytesIO(page_for(client, entry))) as archive:
        assert sorted(archive.namelist()) == sorted(files)
        for name in files:
            assert archive.read(name) == (web / name).read_bytes(), web / name
    return entry


def denied(client, request, permission):
    from tests.integration.app import post

    prompt = post(client, request, 403)["permission_request"]
    assert prompt["app_id"] == request["app_id"] and prompt["method"] == request["method"]
    assert prompt["missing_permissions"] == [permission]


def cycle(client, host, target, survivor):
    from tests.integration.app import online, post

    module = target["app_id"]
    before = post(client, target)
    unaffected = post(client, survivor)
    host.command(f"disable {module}")
    assert "Graceful" in host.wait(module, "Stopped")
    online(client, module, absent=True)
    post(client, target, 503)
    host.wait(survivor["app_id"], "Ready")
    assert post(client, survivor) == unaffected
    host.command(f"enable {module}")
    host.wait(module, "Ready", timeout=45)
    restored = online(client, module)
    assert restored["app_revision"] == target["app_revision"]
    # Reuse both original requests without refreshing revisions or re-granting access.
    assert post(client, target) == before
    assert post(client, survivor) == unaffected


def exercise(a, b, host):
    from tests.integration import live_processor as proc
    from tests.integration.app import access, account, envelope, online, post, wait_apps
    from tests.integration.server import processor_access
    from tests.integration.tenon import wait_module

    account(a, "alpha")
    account(b, "beta")
    apps = {entry["id"]: entry for entry in wait_apps(a, 2)}
    assert set(apps) == set(APPS)
    records = check_app(
        a,
        apps[RECORDS],
        {"browse": RECORD_READ, "record_types": RECORD_READ, "histogram": RECORD_READ},
        (
            "index.html",
            "katex.min.css",
            "katex.min.js",
            "markdown-it.min.js",
            "message.js",
            "reader.css",
            "reader.js",
        ),
    )
    processing = check_app(
        a,
        apps[PROCESSING],
        {"tasks": READ, "processors": READ, "detail": READ, "source": RAW},
        ("index.html", "app.css", "app.js"),
    )
    browse = envelope(records, "browse", {})
    types = envelope(records, "record_types", {})
    # Core's synthetic capture starts at 18:00 +08:00, in the middle minute.
    window = {"start": "2026-12-17T09:59:00Z", "end": "2026-12-17T10:02:00Z"}
    histogram = envelope(records, "histogram", window)
    tasks = envelope(processing, "tasks", {})
    denied(a, browse, RECORD_READ)
    denied(a, tasks, READ)
    processing = access(a, processing, True, [READ])
    wait_module(a, proc.ID)
    processor_access(a, proc.ID, True)
    (processor,) = post(a, envelope(processing, "processors", {}))["items"]
    assert processor["id"] == proc.ID and processor["granted_inputs"]

    # Only the fixture uploads synthetic files; neither App gets write access.
    task = proc.wait(a, proc.put(a, b"partial"), "partial")
    raw = {"raw_data_id": task["raw_data_id"]}
    filtered = envelope(processing, "tasks", raw | {"status": ["failed", "partial"]})
    assert post(a, filtered) == {"items": [task], "next_cursor": None}
    detail = envelope(processing, "detail", {"processing_id": task["id"]})
    assert post(a, detail)["partial"]["gaps"] == [
        {"start_ms": 300, "end_ms": 600, "reason": "window-timeout"}
    ]
    source = envelope(processing, "source", raw)
    denied(a, source, RAW)
    for request in (browse, types, histogram):
        denied(a, request, RECORD_READ)

    records = access(a, records, True, [RECORD_READ])
    denied(a, source, RAW)
    (row,) = proc.rows(a, task)
    assert row["type"] == "digest"
    view = {k: row[k] for k in ("id", "type", "content", "started_at", "ended_at")}
    page = {"items": [view], "next_cursor": None, "skipped": 0}
    assert post(a, browse) == page
    (base,) = post(a, envelope(records, "browse", {"types": ["base"]}))["items"]
    assert base["type"] == "base" and base["id"] != view["id"]
    assert post(a, types) == {"items": ["base", "digest"], "next_cursor": None}
    assert post(a, histogram) == {"counts": [0, 1, 0], "total": 1}
    both = envelope(records, "histogram", window | {"types": ["base", "digest"]})
    assert post(a, both) == {"counts": [0, 2, 0], "total": 2}

    processing = access(a, processing, True, [READ, RAW])
    meta = post(a, source)
    assert meta["id"] == raw["raw_data_id"] and meta["file_size_bytes"] == len(b"partial")
    assert "user_id" not in meta and "sha256" not in meta
    for request in (browse, tasks):
        assert post(b, request, 403)["type"].endswith("/module-disabled")
    access(b, online(b, RECORDS), True, [RECORD_READ])
    access(b, online(b, PROCESSING), True, [READ, RAW])
    for request in (source, detail):
        assert post(b, request, 422)["app_error"]["code"] == "not-found"
    empty = {"items": [], "next_cursor": None}
    assert post(b, tasks) == post(b, types) == empty
    assert post(b, browse) == empty | {"skipped": 0}
    assert post(b, both) == {"counts": [0, 0, 0], "total": 0}

    cycle(a, host, browse, detail)
    cycle(a, host, detail, browse)
    # Host restarts change policy revisions even though the App contract stays stable.
    records = access(a, online(a, RECORDS), True, [])
    denied(a, browse, RECORD_READ)
    assert post(a, source) == meta
    for _ in range(40):
        proc.put(a, b"partial")
    order = {"sort_by": "created_at"}
    first = post(a, envelope(processing, "tasks", order))
    assert len(first["items"]) == 40 and first["next_cursor"]
    assert len({item["id"] for item in first["items"]} | {task["id"]}) == 41
    second = post(a, envelope(processing, "tasks", order | {"cursor": first["next_cursor"]}))
    assert second == {"items": [task], "next_cursor": None}
    access(a, records, True, [RECORD_READ])
    access(a, online(a, PROCESSING), True, [])
    denied(a, tasks, READ)
    denied(a, source, RAW)
    assert view in post(a, browse)["items"]


def scenario(folder, tenon):
    import httpx2
    from tests.integration import live_processor as proc
    from tests.integration.source import CORE, init_runtime, install, install_core
    from tests.integration.tenon import SERVICE, initialize, running

    runtime = folder / "runtime"
    cli = init_runtime(tenon, runtime)

    def manage(*args):
        subprocess.run([*cli, *args], check=True, timeout=20, stdout=subprocess.DEVNULL)

    installed = []
    try:
        install_core(cli, runtime)
        installed.append("eupho.core")
        proc.provider(folder / "processor")
        install(cli, folder / "processor")
        installed.append("lab.hash")
        install(cli, ROOT)
        installed.append(PACKAGE)
        prewarm(runtime, CORE)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        instance = initialize(cli, port)
        manage("grant", CORE, "provide", "eupho.context")
        manage("grant", CORE, "consume", "eupho.app")
        for module in APPS:
            manage("grant", module, "consume", "eupho.context")
            manage("grant", module, "provide", "eupho.app")
        manage("grant", CORE, "provide", "eupho.task_context")
        manage("grant", proc.ID, "consume", "eupho.task_context")
        manage("grant", proc.ID, "provide", SERVICE)
        manage("grant", CORE, "consume", SERVICE)
        modules = (CORE, *APPS, proc.ID)
        for module in modules:
            manage("enable", module)
        url = f"http://127.0.0.1:{port}"
        with (
            running(cli) as host,
            httpx2.Client(base_url=url, trust_env=False, timeout=12) as a,
            httpx2.Client(base_url=url, trust_env=False, timeout=12) as b,
        ):
            for module in modules:
                host.wait(module, "Ready", timeout=45)
            assert a.get("/info").raise_for_status().json()["instance_id"] == instance
            exercise(a, b, host)
    finally:
        for package in reversed(installed):
            manage("uninstall", package, "--cascade")
    print(
        "PASS: both ZIPs, independent grants/revocation and module restarts, account isolation, "
        "browse/types/histogram, processors, 40+1 tasks, partial detail, metadata"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--core", required=True, type=Path)
    parser.add_argument("--tenon", required=True, type=Path)
    args = parser.parse_args()
    if not __debug__ or os.geteuid() == 0:
        parser.error("Use a non-root account and enable assertions")
    sys.path.insert(0, str(args.core.resolve(strict=True)))
    with TemporaryDirectory(prefix="eupho-essentials-", dir="/tmp") as tmp:
        scenario(Path(tmp), args.tenon.resolve(strict=True))

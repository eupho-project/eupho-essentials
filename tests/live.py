"""Opt-in integration with a reviewed Eupho Core #177 checkout, never a live instance."""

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

APP = "eupho.processing.main"
ROOT = Path(__file__).resolve().parents[1]
READ = "processing.read"
RAW = "raw_data.read_metadata"


def scenario(folder, tenon):
    import httpx2
    from tests.integration import live_processor as proc
    from tests.integration.app import access, account, envelope, online, page_for, post
    from tests.integration.server import processor_access
    from tests.integration.source import CORE, init_runtime, install, install_core
    from tests.integration.tenon import SERVICE, initialize, running, wait_module

    runtime = folder / "runtime"
    cli = init_runtime(tenon, runtime)

    def manage(*args):
        subprocess.run([*cli, *args], check=True, timeout=20, stdout=subprocess.DEVNULL)

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    installed = []
    try:
        install_core(cli, runtime)
        installed.append("eupho.core")
        proc.provider(folder / "processor")
        install(cli, folder / "processor")
        installed.append("lab.hash")
        install(cli, ROOT)
        installed.append("eupho.processing")
        (program,) = (runtime / "packages/eupho.processing").iterdir()
        cache = runtime / "cache" / APP
        cache.mkdir(mode=0o700, parents=True, exist_ok=True)
        shutil.copytree(runtime / "cache" / CORE / "uv-cache", cache / "uv-cache", symlinks=True)
        subprocess.run(
            ["./launch", "--prewarm"],
            cwd=program,
            env={"TENON_MODULE_CACHE": str(cache)},
            stdin=subprocess.DEVNULL,
            timeout=300,
            check=True,
        )
        instance = initialize(cli, port)
        for provider, consumer, service in [
            (CORE, APP, "eupho.context"),
            (APP, CORE, "eupho.app"),
            (CORE, proc.ID, "eupho.task_context"),
            (proc.ID, CORE, SERVICE),
        ]:
            manage("grant", provider, "provide", service)
            manage("grant", consumer, "consume", service)
        for module in [CORE, APP, proc.ID]:
            manage("enable", module)
        url = f"http://127.0.0.1:{port}"
        with (
            running(cli) as host,
            httpx2.Client(base_url=url, trust_env=False, timeout=12) as a,
            httpx2.Client(base_url=url, trust_env=False, timeout=12) as b,
        ):
            for module in [CORE, APP, proc.ID]:
                host.wait(module, "Ready", timeout=45)
            assert a.get("/info").raise_for_status().json()["instance_id"] == instance
            account(a, "alpha")
            account(b, "beta")
            entry = access(a, online(a, APP), True, [])
            assert set(entry["exports"]) == {"tasks", "processors", "detail", "source"}
            assert set(entry["requested_permissions"]) == {READ, RAW}
            with zipfile.ZipFile(io.BytesIO(page_for(a, entry))) as archive:
                assert set(archive.namelist()) == {"index.html", "app.css", "app.js"}
                for name in archive.namelist():
                    assert archive.read(name) == (ROOT / "web" / name).read_bytes()
            tasks = envelope(entry, "tasks", {})
            assert post(a, tasks, 403)["permission_request"]["missing_permissions"] == [READ]
            entry = access(a, entry, True, [READ])
            access(b, online(b, APP), True, [READ, RAW])
            wait_module(a, proc.ID)
            processor_access(a, proc.ID, True)
            (processor,) = post(a, envelope(entry, "processors", {}))["items"]
            assert processor["id"] == proc.ID and processor["granted_inputs"]
            # The fixture generates tasks by uploading synthetic files, never via App calls.
            task = proc.wait(a, proc.put(a, b"partial"), "partial")
            raw = {"raw_data_id": task["raw_data_id"]}
            assert post(a, envelope(entry, "tasks", raw | {"status": ["failed", "partial"]}))[
                "items"
            ] == [task]
            detail = envelope(entry, "detail", {"processing_id": task["id"]})
            assert post(a, detail)["partial"]["gaps"]
            source = envelope(entry, "source", raw)
            assert post(a, source, 403)["permission_request"]["missing_permissions"] == [RAW]
            entry = access(a, entry, True, [READ, RAW])
            meta = post(a, source)
            assert meta["id"] == raw["raw_data_id"] and "user_id" not in meta and "sha256" not in meta
            for request in (source, detail):
                assert post(b, request, 422)["app_error"]["code"] == "not-found"
            assert post(b, tasks) == {"items": [], "next_cursor": None}
            for _ in range(40):
                proc.put(a, b"partial")
            first = post(a, envelope(entry, "tasks", {"sort_by": "created_at"}))
            assert len(first["items"]) == 40 and first["next_cursor"]
            second = post(
                a, envelope(entry, "tasks", {"sort_by": "created_at", "cursor": first["next_cursor"]})
            )
            assert second == {"items": [task], "next_cursor": None}
            access(a, entry, True, [])
            post(a, tasks, 403)
            post(a, source, 403)
            print(
                "PASS: ZIP, grants, processors, 40+1 tasks, partial detail, metadata, isolation, revocation"
            )
    finally:
        for package in reversed(installed):
            manage("uninstall", package, "--cascade")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--core", required=True, type=Path)
    parser.add_argument("--tenon", required=True, type=Path)
    args = parser.parse_args()
    if not __debug__ or os.geteuid() == 0:
        parser.error("Use a non-root account and enable assertions")
    sys.path.insert(0, str(args.core.resolve(strict=True)))
    with TemporaryDirectory(prefix="eupho-processing-", dir="/tmp") as tmp:
        scenario(Path(tmp), args.tenon.resolve(strict=True))

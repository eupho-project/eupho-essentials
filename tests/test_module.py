"""Real SDK and pipes, synthetic host and Core. No network or database.

Adapted from eupho-records 4c3cc8c (Apache-2.0) for the processing App.
"""

import asyncio
import fcntl
import hashlib
import io
import json
import os
import socket
import subprocess
import sys
import tarfile
import tempfile
import tomllib
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPEC = tomllib.loads((ROOT / "package.toml").read_text())
(MODULE,) = SPEC["modules"]
CALLER = {"module": "eupho.core.main", "instance": "test-core"}
VIEW = {
    "service": "eupho.context",
    "revision": 1,
    "bindings": [
        {"id": "other", "provider": "other.package.main", "version": "3.1"},
        {"id": "core", "provider": CALLER["module"], "version": "3.1"},
    ],
}
WEB = ["app.css", "app.js", "index.html"]
RAW = "019b0000-0000-7000-8000-000000000012"
TASK = "019b0000-0000-7000-8000-000000000013"
NOW = "2026-12-21T01:02:00.000000Z"


class PackageTests(unittest.TestCase):
    def test_delivery(self):
        package = SPEC["package"]
        self.assertEqual(
            f"{package['namespace']}.{package['id']}.{MODULE['id']}", "eupho.processing.main"
        )
        self.assertEqual(MODULE["name"], "处理任务")
        self.assertEqual((package["version"], MODULE["version"]), ("0.1.0", "0.1.0"))
        self.assertIs(MODULE["pipe"], True)
        self.assertEqual(MODULE["provides"], {"eupho.app": ["3.0"]})
        self.assertEqual(
            MODULE["requires"], [{"service": "eupho.context", "version": "3.1", "optional": False}]
        )
        self.assertEqual(MODULE["command"], ["./launch"])
        self.assertTrue(os.access(ROOT / "launch", os.X_OK))
        self.assertCountEqual(
            package["files"],
            [
                "launch",
                "main.py",
                "processing.py",
                "vendor/",
                "pyproject.toml",
                "uv.lock",
                ".python-version",
                "LICENSE",
                *["web/" + name for name in WEB],
            ],
        )
        for path in package["files"]:
            self.assertTrue((ROOT / path).exists(), path)
        lock = tomllib.loads((ROOT / "uv.lock").read_text())
        (sdk,) = (p for p in lock["package"] if p["name"] == "tenon-module-sdk")
        self.assertTrue(sdk["source"]["git"].endswith("#b2a6767ccabf648ef1b9d20d6e86dabde135858a"))

    def test_launch_isolates_delivery_socket_until_exec(self):
        # Stub only the private cache executables; never fetch a toolchain in an offline test.
        with tempfile.TemporaryDirectory(prefix="eupho-launch-") as tmp, socket.socket() as delivery:
            root = Path(tmp).resolve()
            cache = root / "cache"
            (cache / "venv/bin").mkdir(parents=True)
            (root / "vendor").mkdir()
            arch = os.uname().machine
            uv = cache / f"uv-0.13.6-{arch}"
            fd = delivery.fileno()
            uv.write_text(f"#!/bin/bash\n[[ ! -S /proc/self/fd/{fd} ]] || exit 1\necho prepared\n")
            uv.chmod(0o700)
            digest = hashlib.sha256(uv.read_bytes()).hexdigest()
            (root / f"vendor/{arch}.binary.sha256").write_text(f"{digest}  {uv.name}\n")
            python = cache / "venv/bin/python"
            python.write_text(f'#!/bin/bash\n[[ -S /proc/self/fd/{fd} ]] || exit 1\necho "$@"\n')
            python.chmod(0o700)
            for args, output in [(["--prewarm"], ""), ([], "-IB main.py\n")]:
                proc = subprocess.run(
                    [ROOT / "launch", *args],
                    cwd=root,
                    pass_fds=(fd,),
                    env={"TENON_MODULE_CACHE": str(cache)},
                    capture_output=True,
                    text=True,
                    timeout=5,
                    check=True,
                )
                self.assertEqual(proc.stdout, output)
                self.assertEqual(proc.stderr, "prepared\n")

    def test_uv_archives_and_binaries(self):
        vendor = ROOT / "vendor"
        for arch in ("x86_64", "aarch64"):
            digest, filename = (vendor / f"{arch}.archive.sha256").read_text().split()
            self.assertEqual(filename, f"uv-{arch}-unknown-linux-musl.tar.gz")
            path = vendor / filename
            with path.open("rb") as f:
                self.assertEqual(hashlib.file_digest(f, "sha256").hexdigest(), digest)
            digest, binary = (vendor / f"{arch}.binary.sha256").read_text().split()
            self.assertEqual(binary, f"uv-0.13.6-{arch}")
            with tarfile.open(path) as archive, archive.extractfile(filename[:-7] + "/uv") as f:
                self.assertEqual(hashlib.file_digest(f, "sha256").hexdigest(), digest)


def call(user, **fields):
    return {
        "subject": f"partition-{user}",
        "method": "tasks",
        "input": {},
        "user_context": f"grant-{user}",
        **fields,
    }


class ModuleTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.channel, child = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        self.addCleanup(self.channel.close)
        with child:
            fd = child.fileno()
            self.proc = await asyncio.create_subprocess_exec(
                sys.executable,
                "-IB",
                "main.py",
                cwd=ROOT,
                pass_fds=(fd,),
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
            )
        self.addAsyncCleanup(self.stop)
        self.send(
            id=1,
            method="tenon.initialize",
            params={
                "module": {"id": "eupho.processing.main", "version": MODULE["version"]},
                "protocol": "1.0",
                "instance": "test-app",
                "config": {},
                "resources": {},
                "dependencies": [VIEW],
                "pipe": {"version": "1.0", "fd": fd},
            },
        )
        self.assertEqual(await self.result(1), {})
        ready = await self.read()
        self.assertEqual(ready["method"], "tenon.ready")
        self.send(id=ready["id"], result={})

    async def stop(self):
        if self.proc.returncode is None:
            try:
                self.send(id=100, method="tenon.shutdown", params={})
                self.assertEqual(await self.result(100), {})
                self.assertEqual(await asyncio.wait_for(self.proc.wait(), 3), 0)
            finally:
                self.proc.stdin.close()
                if self.proc.returncode is None:
                    self.proc.kill()
                    await self.proc.wait()

    def send(self, **frame):
        self.proc.stdin.write(json.dumps({"jsonrpc": "2.0", **frame}).encode() + b"\n")

    def invoke(self, key, method, args, **fields):
        self.send(
            id=key,
            method="tenon.invoke",
            params={
                "caller": CALLER,
                "service": "eupho.app",
                "version": "3.0",
                "timeout_ms": 3000,
                "method": method,
                "arguments": args,
                **fields,
            },
        )

    async def read(self):
        return json.loads(await asyncio.wait_for(self.proc.stdout.readline(), 3))

    async def result(self, key):
        frame = await self.read()
        self.assertEqual(frame["id"], key)
        self.assertIn("result", frame)
        return frame["result"]

    async def test_frontend(self):
        self.invoke(2, "describe", {})
        desc = await self.result(2)
        self.assertEqual(set(desc), {"exports", "requested_permissions", "frontend"})
        self.assertEqual(
            desc["exports"],
            {
                "tasks": {"permissions": ["processing.read"]},
                "detail": {"permissions": ["processing.read"]},
                "processors": {"permissions": ["processing.read"]},
                "source": {"permissions": ["raw_data.read_metadata"]},
            },
        )
        self.assertEqual(desc["requested_permissions"], ["processing.read", "raw_data.read_metadata"])
        self.assertEqual(list(desc["frontend"]), ["default"])
        self.invoke(3, "get_frontend", {"entry": "default", "pipe_id": "archive"})
        request = await self.read()
        self.assertEqual(request["method"], "tenon.pipe.accept")
        self.assertEqual(request["params"], {"pipe_id": "archive"})
        r, w = os.pipe()
        with os.fdopen(r, "rb", buffering=0) as reader:
            with os.fdopen(w, "wb", buffering=0) as writer:
                # Fill even a large pipe to force backpressure until the receipt.
                padding = bytes(fcntl.fcntl(w, fcntl.F_GETPIPE_SZ))
                self.assertEqual(writer.write(padding), len(padding))
                socket.send_fds(self.channel, [request["id"].to_bytes(8, "big")], [w])
            self.send(
                id=request["id"],
                result={
                    "caller": CALLER,
                    "pipe_id": "archive",
                    "service": "eupho.app",
                    "version": "3.0",
                    "direction": "receive",
                },
            )
            # No draining until acceptance: a synchronous writer would deadlock.
            self.assertEqual(await self.result(3), {"accepted": True})
            self.assertEqual(reader.read(len(padding)), padding)
            data = await asyncio.wait_for(asyncio.to_thread(reader.read), 3)
        self.assertEqual(
            desc["frontend"]["default"],
            {
                "runtime": "1.0",
                "size": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
            },
        )
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            self.assertEqual(z.namelist(), WEB)
            for item in z.infolist():
                self.assertEqual(item.external_attr >> 16, 0o100644)
                self.assertEqual(item.date_time, (1980, 1, 1, 0, 0, 0))
                self.assertEqual(z.read(item), (ROOT / "web" / item.filename).read_bytes())
        self.invoke(4, "describe", {})
        self.assertEqual(await self.result(4), desc)

    async def test_admission_and_pipe_direction(self):
        bad = [
            {"caller": dict(CALLER, module="other.package.main")},
            {"caller": dict(CALLER, instance="")},
            {"service": "other.app"},
            {"version": "2.0"},
        ]
        for key, fields in enumerate(bad, 2):
            self.invoke(key, "describe", {}, **fields)
            self.assertEqual((await self.read())["error"]["data"]["type"], "permission-denied")
        for key, args in enumerate(
            [{"entry": "phone", "pipe_id": "x"}, {"entry": "default", "pipe_id": ""}], 6
        ):
            self.invoke(key, "get_frontend", args)
            self.assertEqual((await self.read())["error"]["data"]["type"], "invalid-input")
        self.invoke(8, "get_frontend", {"entry": "default", "pipe_id": "x"})
        request = await self.read()
        self.send(
            id=request["id"],
            result={
                "caller": CALLER,
                "pipe_id": "x",
                "service": "eupho.app",
                "version": "3.0",
                "direction": "send",
            },
        )
        self.assertIn("error", await self.read())

    async def test_two_users_reversed_replies(self):
        pending = {}
        for key, user in [(17, "alice"), (28, "bob")]:
            self.invoke(key, "call", call(user))
            request = await self.read()
            self.assertEqual(request["method"], "tenon.call")
            params = request["params"]
            self.assertEqual(params["binding"], "core")
            self.assertEqual(params["method"], "read_processing")
            self.assertEqual(params["parent_id"], key)
            self.assertTrue(0 < params["timeout_ms"] <= 3000)
            self.assertEqual(
                params["arguments"],
                {
                    "user_context": f"grant-{user}",
                    "filter": {
                        "limit": 40,
                        "order": "desc",
                        "sort_by": "updated_at",
                    },
                },
            )
            pending[user] = request["id"]
        for key, user in [(28, "bob"), (17, "alice")]:
            row = {
                "id": TASK,
                "raw_data_id": RAW,
                "processor": f"example.test.{user}",
                "processor_version": "0.3.0",
                "status": "succeeded",
                "attempts": 1,
                "result_count": 0,
                "failure": None,
                "created_at": NOW,
                "updated_at": NOW,
            }
            self.send(
                id=pending[user], result={"items": [dict(row, user_id="private")], "next_cursor": None}
            )
            self.assertEqual(
                await self.result(key),
                {
                    "status": 200,
                    "body": {"items": [row], "next_cursor": None},
                },
            )

    async def test_bound_read_methods(self):
        details = {
            "id": TASK,
            "raw_data_id": RAW,
            "processor": "example.test.main",
            "processor_version": "0.3.0",
            "status": "partial",
            "attempts": 1,
            "result_count": 0,
            "failure": None,
            "created_at": NOW,
            "updated_at": NOW,
            "partial": {"succeeded_units": 2, "failed_units": 1, "gaps_truncated": False, "gaps": []},
        }
        metadata = {
            "id": RAW,
            "type": "audio",
            "file_name": None,
            "started_at": NOW,
            "ended_at": None,
            "file_size_bytes": 0,
            "media_type": None,
        }
        for key, (method, args, operation, query, body) in enumerate(
            [
                ("detail", {"processing_id": TASK}, "get_processing", {"processing_id": TASK}, details),
                ("source", {"raw_data_id": RAW}, "get_raw_data", {"raw_data_id": RAW}, metadata),
                (
                    "processors",
                    {"cursor": "example.test.main"},
                    "read_processors",
                    {"filter": {"limit": 100, "cursor": "example.test.main"}},
                    {"items": [], "next_cursor": None},
                ),
            ],
            2,
        ):
            self.invoke(key, "call", call("alice", method=method, input=args))
            req = await self.read()
            self.assertEqual(req["method"], "tenon.call")
            params = req["params"]
            self.assertEqual(params["method"], operation)
            self.assertEqual(params["parent_id"], key)
            self.assertEqual(params["arguments"], {"user_context": "grant-alice", **query})
            self.send(id=req["id"], result=dict(body, private="secret", user_context="grant-alice"))
            self.assertEqual(await self.result(key), {"status": 200, "body": body})

    async def test_rejects_unexported_and_untrusted_calls(self):
        for key, (fields, code) in enumerate(
            [
                ({"method": "submit_processing"}, "method-not-exported"),
                ({"method": "preview_processing_batch"}, "method-not-exported"),
                ({"method": "submit_processing_batch"}, "method-not-exported"),
                ({"method": "get_raw_data"}, "method-not-exported"),
                ({"method": []}, "method-not-exported"),
                ({"subject": ""}, "permission-denied"),
                ({"user_context": None}, "permission-denied"),
                ({"input_file": {}}, "invalid-input"),
                ({"output_file": {}}, "invalid-input"),
                ({"input": {"user_context": "fake"}}, "invalid-input"),
            ],
            2,
        ):
            self.invoke(key, "call", call("alice", **fields))
            reply = await self.result(key)
            self.assertEqual(set(reply), {"error"})
            self.assertEqual(set(reply["error"]), {"code", "message"})
            self.assertEqual(reply["error"]["code"], code)

    async def test_parent_cancellation_discards_late_callback(self):
        self.invoke(17, "call", call("alice"))
        request = await self.read()
        self.send(method="tenon.cancel", params={"id": 17})
        cancel = await self.read()
        self.assertEqual(cancel["method"], "tenon.cancel")
        self.assertEqual(cancel["params"], {"id": request["id"]})
        self.send(id=request["id"], result={"items": [], "next_cursor": None})
        self.invoke(18, "describe", {})
        self.assertIn("frontend", await self.result(18))

    async def test_sanitized_errors_without_retries(self):
        for key, kind in enumerate(
            [
                "input-too-large",
                "permission-denied",
                "invalid-input",
                "invalid-cursor",
                "not-found",
                "private-error",
            ],
            2,
        ):
            self.invoke(key, "call", call("alice"))
            req = await self.read()
            self.assertEqual(req["params"]["parent_id"], key)
            self.send(
                id=req["id"],
                error={
                    "code": -32020,
                    "message": "secret",
                    "data": {"type": kind, "details": "private"},
                },
            )
            result = await self.result(key)
            self.assertNotIn("secret", str(result))
            self.assertNotIn("private", str(result))
            self.assertEqual(
                result["error"]["code"], kind if kind != "private-error" else "interrupted"
            )

    async def test_context_versions(self):
        for revision, version in enumerate(["3.0", "4.0", "3.2"], 2):
            binding = dict(VIEW["bindings"][1], version=version)
            self.send(
                method="tenon.services_changed",
                params=dict(VIEW, revision=revision, bindings=[binding]),
            )
            self.invoke(revision, "call", call("alice"))
            if version == "3.2":
                req = await self.read()
                self.assertEqual(req["method"], "tenon.call")
                self.send(id=req["id"], result={"items": [], "next_cursor": None})
                self.assertEqual((await self.result(revision))["status"], 200)
            else:
                self.assertEqual((await self.result(revision))["error"]["code"], "interrupted")

    async def test_rebind_discards_late_result(self):
        self.invoke(19, "call", call("bob"))
        req = await self.read()
        self.send(method="tenon.services_changed", params=dict(VIEW, revision=2, bindings=[]))
        self.send(id=req["id"], result={"items": [], "next_cursor": None})
        self.assertEqual((await self.result(19))["error"]["code"], "interrupted")

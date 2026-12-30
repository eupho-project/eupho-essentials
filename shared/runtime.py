"""Shared Tenon App 3.0 transport adapted from Eupho Records and Processing.

One process per module. Only the frontend bundle and service declaration are
reused between invocations; contexts, bindings and deadlines are per call.
"""

import asyncio
import hashlib
import io
import tomllib
import zipfile
from pathlib import Path

from tenon_sdk import RpcError, ServiceError, Session

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = tomllib.loads((ROOT / "package.toml").read_text(encoding="utf-8"))
CORE = "eupho.core.main"
APP = "eupho.app"
VERSION = "3.0"


def archive(module_id):
    """Use the same explicit web allowlist for installation and ZIP delivery."""
    prefix = f"modules/{module_id}/web/"
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as out:
        for path in sorted(MANIFEST["package"]["files"]):
            if not path.startswith(prefix):
                continue
            entry = zipfile.ZipInfo(path.removeprefix(prefix))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            out.writestr(entry, (ROOT / path).read_bytes())
    return data.getvalue()


def nonempty(value):
    return isinstance(value, str) and bool(value.strip())


class Runtime:
    def __init__(self, peer, module, app):
        self.peer = peer
        self.app = app
        self.minimum = next(
            req["version"] for req in module["requires"] if req["service"] == "eupho.context"
        )
        self.bundle = archive(module["id"])
        self.description = {
            "frontend": {
                "default": {
                    "runtime": "1.0",
                    "size": len(self.bundle),
                    "sha256": hashlib.sha256(self.bundle).hexdigest(),
                }
            },
            "exports": {key: {"permissions": [value]} for key, value in app.PERMISSIONS.items()},
            "requested_permissions": sorted(set(app.PERMISSIONS.values())),
        }
        self.writers = set()
        self.accepting = 0

    def binding(self):
        return self.peer.select("eupho.context", CORE, self.minimum)

    async def initialize(self, config):
        if config or not self.binding():
            raise ValueError("unexpected config or missing Core binding")

    async def close(self):
        for task in self.writers:
            task.cancel()
        await asyncio.gather(*self.writers, return_exceptions=True)

    async def write(self, pipe, reply):
        # The SDK sends the reply in the invoke task, after the handler returns.
        # Even if stdout stalls, do not begin a write before that task completes.
        try:
            await asyncio.shield(reply)
            async with asyncio.timeout(10):
                await pipe.write(self.bundle)
        except OSError, RpcError, ValueError:
            # Close for EOF; no retry or second reply after acceptance.
            pass

    async def frontend(self, caller, args, timeout):
        if (
            set(args) != {"entry", "pipe_id"}
            or args["entry"] != "default"
            or not nonempty(args["pipe_id"])
        ):
            raise ServiceError("invalid-input")
        if self.accepting + len(self.writers) >= 4:
            raise ServiceError("overloaded")
        self.accepting += 1
        try:
            pipe = await self.peer.accept_pipe(
                args["pipe_id"],
                caller=caller,
                service=APP,
                version=VERSION,
                direction="receive",
                timeout=min(timeout, 5),
            )
        except OSError, RpcError, ValueError:
            raise ServiceError("interrupted") from None
        finally:
            self.accepting -= 1

        def finished(task):
            # Also close if shutdown cancelled the writer before it first ran.
            pipe.close()
            self.writers.discard(task)

        task = asyncio.create_task(self.write(pipe, asyncio.current_task()))
        self.writers.add(task)
        task.add_done_callback(finished)
        return {"accepted": True}

    def error(self, code):
        if code not in self.app.MESSAGES:
            code = "interrupted"
        return {"error": {"code": code, "message": self.app.MESSAGES[code]}}

    async def call(self, key, args, timeout):
        method = args.get("method")
        if not isinstance(method, str) or method not in self.app.PERMISSIONS:
            return self.error("method-not-exported")
        if not nonempty(args.get("subject")) or not nonempty(args.get("user_context")):
            return self.error("permission-denied")
        if set(args) != {"subject", "method", "input", "user_context"}:
            return self.error("invalid-input")
        binding = self.binding()
        loop = asyncio.get_running_loop()
        deadline = loop.time() + min(timeout, 10)

        def check_binding():
            if not binding or self.binding() != binding or loop.time() >= deadline:
                raise self.app.Rejected("interrupted")

        async def call_core(*, method, parent_id, arguments):
            # Never change the account, parent call or Core instance mid-query.
            check_binding()
            if parent_id != key or arguments.get("user_context") != args["user_context"]:
                raise self.app.Rejected("permission-denied")
            remaining = int((deadline - loop.time()) * 1000)
            if remaining <= 0:
                raise self.app.Rejected("interrupted")
            result = await self.peer.call(
                binding, method, arguments, parent=key, timeout_ms=min(remaining, 5000)
            )
            check_binding()
            return result

        try:
            async with asyncio.timeout_at(deadline):
                body = await self.app.dispatch(
                    method,
                    args["input"],
                    parent_id=key,
                    user_context=args["user_context"],
                    call_core=call_core,
                )
            check_binding()
        except self.app.Rejected as exc:
            return self.error(str(exc))
        except RpcError as exc:
            return self.error(exc.kind)
        except OSError, ValueError:
            return self.error("interrupted")
        return {"status": 200, "body": body}

    async def invoke(self, key, params):
        caller, args = params.get("caller"), params.get("arguments")
        if (
            params.get("service") != APP
            or params.get("version") != VERSION
            or not isinstance(caller, dict)
            or caller.get("module") != CORE
            or not nonempty(caller.get("instance"))
        ):
            raise ServiceError("permission-denied")
        if not isinstance(args, dict):
            raise ServiceError("invalid-input")
        method = params.get("method")
        if method == "describe" and not args:
            return self.description
        ms = params.get("timeout_ms")
        if type(ms) is not int or not 0 < ms < 2**53:
            raise ServiceError("invalid-input")
        if method == "get_frontend":
            return await self.frontend(caller, args, ms / 1000)
        if method == "call":
            return await self.call(key, args, ms / 1000)
        raise ServiceError("invalid-input")


async def serve(local_id, app):
    (module,) = (row for row in MANIFEST["modules"] if row["id"] == local_id)
    package = MANIFEST["package"]
    identity = f"{package['namespace']}.{package['id']}.{local_id}"
    peer = await Session.stdio()
    runtime = Runtime(peer, module, app)
    await peer.run(identity, module["version"], runtime.initialize, runtime.invoke, close=runtime.close)

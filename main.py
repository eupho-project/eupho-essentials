"""Tenon entry for Eupho Records. All user data lives inside a single App call."""

import asyncio
import hashlib
import io
import sys
import tomllib
import zipfile
from pathlib import Path

from tenon_sdk import RpcError, ServiceError, Session

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))  # -I: only add the approved package root.
from records import Rejected, browse, histogram, record_types

MANIFEST = tomllib.loads((ROOT / 'package.toml').read_text(encoding='utf-8'))
MODULE, = MANIFEST['modules']
CORE = 'eupho.core.main'
APP = 'eupho.app'
VERSION = '3.0'
METHODS = {'browse': browse, 'histogram': histogram, 'record_types': record_types}
MESSAGES = {
    'permission-denied': '请检查登录状态与读取权限',
    'invalid-input': '查询范围或游标无效',
    'method-not-exported': '不支持此操作',
    'input-too-large': '记录过大，无法显示',
    'interrupted': '暂时无法读取记录',
}


def archive():
    """Use the same explicit web allowlist for installation and ZIP delivery."""
    data = io.BytesIO()
    with zipfile.ZipFile(data, 'w') as out:
        for path in sorted(MANIFEST['package']['files']):
            if not path.startswith('web/'):
                continue
            entry = zipfile.ZipInfo(path.removeprefix('web/'))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            out.writestr(entry, (ROOT / path).read_bytes())
    return data.getvalue()


def nonempty(value):
    return isinstance(value, str) and bool(value.strip())


def error(code):
    if code not in MESSAGES:
        code = 'interrupted'
    return {'error': {'code': code, 'message': MESSAGES[code]}}


class Records:
    def __init__(self, peer):
        self.peer = peer
        self.bundle = archive()
        self.description = {
            'frontend': {'default': {
                'runtime': '1.0', 'size': len(self.bundle),
                'sha256': hashlib.sha256(self.bundle).hexdigest(),
            }},
            'exports': {name: {'permissions': ['records.read']} for name in METHODS},
            'requested_permissions': ['records.read'],
        }
        self.writers = set()

    def binding(self):
        return self.peer.select('eupho.context', CORE, '3.3')

    async def initialize(self, config):
        if config or not self.binding():
            raise ValueError('unexpected config or missing Core binding')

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
        except (OSError, RpcError, ValueError):
            # Close for EOF; no retry or second reply after acceptance.
            pass

    async def frontend(self, caller, args, timeout):
        if (set(args) != {'entry', 'pipe_id'} or args['entry'] != 'default'
                or not nonempty(args['pipe_id'])):
            raise ServiceError('invalid-input')
        if len(self.writers) >= 4:
            raise ServiceError('overloaded')
        try:
            pipe = await self.peer.accept_pipe(
                args['pipe_id'], caller=caller, service=APP, version=VERSION,
                direction='receive', timeout=min(timeout, 5),
            )
        except (OSError, RpcError, ValueError):
            raise ServiceError('interrupted') from None

        def finished(task):
            # Also close if shutdown cancelled the writer before it first ran.
            pipe.close()
            self.writers.discard(task)

        task = asyncio.create_task(self.write(pipe, asyncio.current_task()))
        self.writers.add(task)
        task.add_done_callback(finished)
        return {'accepted': True}

    async def call(self, key, args, timeout):
        method = args.get('method')
        if not isinstance(method, str) or method not in METHODS:
            return error('method-not-exported')
        if not nonempty(args.get('subject')) or not nonempty(args.get('user_context')):
            return error('permission-denied')
        if set(args) != {'subject', 'method', 'input', 'user_context'}:
            return error('invalid-input')
        binding = self.binding()
        loop = asyncio.get_running_loop()
        deadline = loop.time() + min(timeout, 10)

        async def call_core(*, method, parent_id, arguments):
            remaining = int((deadline - loop.time()) * 1000)
            if not binding or self.binding() != binding or remaining <= 0:
                raise Rejected('interrupted')
            try:
                page = await self.peer.call(
                    binding, method, arguments, parent=parent_id,
                    timeout_ms=min(remaining, 5000),
                )
            except RpcError as exc:
                if exc.kind in ('input-too-large', 'permission-denied', 'invalid-input'):
                    raise Rejected(exc.kind) from None
                raise Rejected('interrupted') from None
            if self.binding() != binding or loop.time() >= deadline:
                raise Rejected('interrupted')
            return page

        try:
            async with asyncio.timeout_at(deadline):
                body = await METHODS[method](
                    args['input'], parent_id=key, user_context=args['user_context'], call_core=call_core,
                )
        except Rejected as exc:
            return error(str(exc))
        except OSError:  # includes TimeoutError
            return error('interrupted')
        return {'status': 200, 'body': body}

    async def invoke(self, key, params):
        caller, args = params.get('caller'), params.get('arguments')
        if (params.get('service') != APP or params.get('version') != VERSION
                or not isinstance(caller, dict) or caller.get('module') != CORE
                or not nonempty(caller.get('instance'))):
            raise ServiceError('permission-denied')
        if not isinstance(args, dict):
            raise ServiceError('invalid-input')
        method = params.get('method')
        if method == 'describe' and not args:
            return self.description
        ms = params.get('timeout_ms')
        if type(ms) is not int or not 0 < ms < 2**53:
            raise ServiceError('invalid-input')
        if method == 'get_frontend':
            return await self.frontend(caller, args, ms / 1000)
        if method == 'call':
            return await self.call(key, args, ms / 1000)
        raise ServiceError('invalid-input')


async def main():
    peer = await Session.stdio()
    app = Records(peer)
    await peer.run('eupho.records.main', MODULE['version'], app.initialize,
                   app.invoke, close=app.close)


if __name__ == '__main__':
    try:
        asyncio.run(main())
    except (OSError, EOFError, ValueError, TypeError, KeyError, RpcError, RecursionError):
        sys.exit('记录应用启动或通信失败，请检查版本、绑定和服务许可。')

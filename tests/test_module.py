"""Real SDK process and pipes, synthetic Tenon host and Core. No network or database."""

import asyncio
import fcntl
import hashlib
import io
import json
import os
import socket
import sys
import tarfile
import tomllib
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPEC = tomllib.loads((ROOT / 'package.toml').read_text())
MODULE, = SPEC['modules']
CALLER = {'module': 'eupho.core.main', 'instance': 'test-core'}
VIEW = {'service': 'eupho.context', 'revision': 1, 'bindings': [
    {'id': 'other', 'provider': 'other.package.main', 'version': '3.0'},
    {'id': 'core', 'provider': CALLER['module'], 'version': '3.3'},
]}
WEB = ['index.html', 'reader.css', 'reader.js']


class PackageTests(unittest.TestCase):
    def test_delivery(self):
        package = SPEC['package']
        self.assertEqual(f"{package['namespace']}.{package['id']}.{MODULE['id']}", 'eupho.records.main')
        self.assertEqual(MODULE['name'], '记录')
        self.assertIs(MODULE['pipe'], True)
        self.assertEqual(MODULE['provides'], {'eupho.app': ['3.0']})
        self.assertEqual(MODULE['requires'], [{'service': 'eupho.context', 'version': '3.3', 'optional': False}])
        self.assertEqual(MODULE['command'], ['./launch'])
        self.assertTrue(os.access(ROOT / 'launch', os.X_OK))
        self.assertCountEqual(package['files'], [
            'launch', 'main.py', 'records.py', 'vendor/', 'pyproject.toml', 'uv.lock',
            '.python-version', 'LICENSE', *['web/' + name for name in WEB],
        ])
        for path in package['files']:
            self.assertTrue((ROOT / path).exists(), path)
        lock = tomllib.loads((ROOT / 'uv.lock').read_text())
        sdk, = (p for p in lock['package'] if p['name'] == 'tenon-module-sdk')
        self.assertTrue(sdk['source']['git'].endswith('#96370915c357f82a95ceff36e7044dec2296bc99'))

    def test_uv_archives_and_binaries(self):
        vendor = ROOT / 'vendor'
        for arch in ('x86_64', 'aarch64'):
            digest, filename = (vendor / f'{arch}.archive.sha256').read_text().split()
            self.assertEqual(filename, f'uv-{arch}-unknown-linux-musl.tar.gz')
            path = vendor / filename
            with path.open('rb') as f:
                self.assertEqual(hashlib.file_digest(f, 'sha256').hexdigest(), digest)
            digest, binary = (vendor / f'{arch}.binary.sha256').read_text().split()
            self.assertEqual(binary, f'uv-0.13.6-{arch}')
            with tarfile.open(path) as archive, archive.extractfile(filename[:-7] + '/uv') as f:
                self.assertEqual(hashlib.file_digest(f, 'sha256').hexdigest(), digest)


def call(user, **fields):
    return {'subject': f'partition-{user}', 'method': 'browse', 'input': {},
            'user_context': f'grant-{user}', **fields}


class ModuleTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.channel, child = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        self.addCleanup(self.channel.close)
        with child:
            fd = child.fileno()
            self.proc = await asyncio.create_subprocess_exec(
                sys.executable, '-B', 'main.py', cwd=ROOT, pass_fds=(fd,),
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            )
        self.addAsyncCleanup(self.stop)
        self.send(id=1, method='tenon.initialize', params={
            'module': {'id': 'eupho.records.main', 'version': MODULE['version']},
            'protocol': '1.0', 'instance': 'test-app', 'config': {}, 'resources': {},
            'dependencies': [VIEW], 'pipe': {'version': '1.0', 'fd': fd},
        })
        self.assertEqual(await self.result(1), {})
        ready = await self.read()
        self.assertEqual(ready['method'], 'tenon.ready')
        self.send(id=ready['id'], result={})

    async def stop(self):
        if self.proc.returncode is None:
            try:
                self.send(id=100, method='tenon.shutdown', params={})
                self.assertEqual(await self.result(100), {})
                self.assertEqual(await asyncio.wait_for(self.proc.wait(), 3), 0)
            finally:
                self.proc.stdin.close()
                if self.proc.returncode is None:
                    self.proc.kill()
                    await self.proc.wait()

    def send(self, **frame):
        self.proc.stdin.write(json.dumps({'jsonrpc': '2.0', **frame}).encode() + b'\n')

    def invoke(self, key, method, args, **fields):
        self.send(id=key, method='tenon.invoke', params={
            'caller': CALLER, 'service': 'eupho.app', 'version': '3.0',
            'timeout_ms': 3000, 'method': method, 'arguments': args, **fields,
        })

    async def read(self):
        return json.loads(await asyncio.wait_for(self.proc.stdout.readline(), 3))

    async def result(self, key):
        frame = await self.read()
        self.assertEqual(frame['id'], key)
        self.assertIn('result', frame)
        return frame['result']

    async def test_frontend(self):
        self.invoke(2, 'describe', {})
        desc = await self.result(2)
        self.assertEqual(desc['exports'], {
            'browse': {'permissions': ['records.read']},
            'histogram': {'permissions': ['records.read']},
            'record_types': {'permissions': ['records.read']},
        })
        self.assertEqual(desc['requested_permissions'], ['records.read'])
        self.assertEqual(list(desc['frontend']), ['default'])
        self.invoke(3, 'get_frontend', {'entry': 'default', 'pipe_id': 'archive'})
        request = await self.read()
        self.assertEqual(request['method'], 'tenon.pipe.accept')
        self.assertEqual(request['params'], {'pipe_id': 'archive'})
        r, w = os.pipe()
        with os.fdopen(r, 'rb', buffering=0) as reader:
            with os.fdopen(w, 'wb', buffering=0) as writer:
                # Fill even a large pipe to force backpressure until the receipt.
                padding = bytes(fcntl.fcntl(w, fcntl.F_GETPIPE_SZ))
                self.assertEqual(writer.write(padding), len(padding))
                socket.send_fds(self.channel, [request['id'].to_bytes(8, 'big')], [w])
            self.send(id=request['id'], result={
                'caller': CALLER, 'pipe_id': 'archive', 'service': 'eupho.app',
                'version': '3.0', 'direction': 'receive',
            })
            # No draining until acceptance: a synchronous writer would deadlock.
            self.assertEqual(await self.result(3), {'accepted': True})
            self.assertEqual(reader.read(len(padding)), padding)
            data = await asyncio.wait_for(asyncio.to_thread(reader.read), 3)
        self.assertEqual(desc['frontend']['default'], {
            'runtime': '1.0', 'size': len(data), 'sha256': hashlib.sha256(data).hexdigest(),
        })
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            self.assertEqual(z.namelist(), WEB)
            for item in z.infolist():
                self.assertEqual(item.external_attr >> 16, 0o100644)
                self.assertEqual(item.date_time, (1980, 1, 1, 0, 0, 0))
                self.assertEqual(z.read(item), (ROOT / 'web' / item.filename).read_bytes())
        self.invoke(4, 'describe', {})
        self.assertEqual(await self.result(4), desc)

    async def test_admission_and_pipe_direction(self):
        bad = [{'caller': dict(CALLER, module='other.package.main')},
               {'caller': dict(CALLER, instance='')}, {'service': 'other.app'}, {'version': '2.0'}]
        for key, fields in enumerate(bad, 2):
            self.invoke(key, 'describe', {}, **fields)
            self.assertEqual((await self.read())['error']['data']['type'], 'permission-denied')
        for key, args in enumerate([{'entry': 'phone', 'pipe_id': 'x'},
                                    {'entry': 'default', 'pipe_id': ''}], 6):
            self.invoke(key, 'get_frontend', args)
            self.assertEqual((await self.read())['error']['data']['type'], 'invalid-input')
        self.invoke(8, 'get_frontend', {'entry': 'default', 'pipe_id': 'x'})
        request = await self.read()
        self.send(id=request['id'], result={
            'caller': CALLER, 'pipe_id': 'x', 'service': 'eupho.app',
            'version': '3.0', 'direction': 'send',
        })
        self.assertIn('error', await self.read())

    async def test_two_users_reversed_replies(self):
        pending = {}
        for key, user in [(17, 'alice'), (28, 'bob')]:
            self.invoke(key, 'call', call(user))
            request = await self.read()
            self.assertEqual(request['method'], 'tenon.call')
            params = request['params']
            self.assertEqual(params['binding'], 'core')
            self.assertEqual(params['method'], 'read_records')
            self.assertEqual(params['parent_id'], key)
            self.assertTrue(0 < params['timeout_ms'] <= 3000)
            self.assertEqual(params['arguments'], {'user_context': f'grant-{user}', 'filter': {
                'limit': 100, 'order': 'desc', 'time_match': 'starts_in', 'exclude_type': ['base'],
            }})
            pending[user] = request['id']
        for key, user in [(28, 'bob'), (17, 'alice')]:
            row = dict(id='r', type='note', content=user, started_at='2026-01-02T03:00:00Z', ended_at=None)
            self.send(id=pending[user], result={'items': [dict(row, data='private')], 'next_cursor': None})
            self.assertEqual(await self.result(key), {
                'status': 200, 'body': {'items': [row], 'next_cursor': None, 'skipped': 0},
            })

    async def test_histogram_invocation(self):
        bounds = {'start': '2026-12-30T00:00:00Z', 'end': '2026-12-30T00:02:00Z'}
        self.invoke(14, 'call', call('alice', method='histogram', input=bounds))
        request = await self.read()
        params = request['params']
        self.assertEqual(params['method'], 'record_histogram')
        self.assertEqual(params['parent_id'], 14)
        self.assertEqual(params['arguments'], {
            'user_context': 'grant-alice',
            'filter': dict(bounds, time_match='starts_in', interval_seconds=60, exclude_type=['base']),
        })
        self.send(id=request['id'], result=dict(bounds, interval_seconds=60, total=2, counts=[0, 2]))
        self.assertEqual(await self.result(14), {'status': 200, 'body': {'total': 2, 'counts': [0, 2]}})

    async def test_catalog_uses_current_invocation(self):
        self.invoke(11, 'call', call('alice', method='record_types', input={'cursor': 'after'}))
        request = await self.read()
        params = request['params']
        self.assertEqual(params['binding'], 'core')
        self.assertEqual(params['method'], 'read_record_types')
        self.assertEqual(params['parent_id'], 11)
        self.assertEqual(params['arguments'], {
            'user_context': 'grant-alice', 'filter': {'limit': 100, 'cursor': 'after'},
        })
        self.send(id=request['id'], result={'items': ['weather'], 'next_cursor': None, 'private': 'secret'})
        self.assertEqual(await self.result(11), {
            'status': 200, 'body': {'items': ['weather'], 'next_cursor': None},
        })
        self.invoke(12, 'call', call('bob', method='record_types'))
        request = await self.read()
        self.assertEqual(request['params']['arguments'], {'user_context': 'grant-bob', 'filter': {'limit': 100}})
        self.send(id=request['id'], error={'code': -32020, 'message': 'secret', 'data': {'type': 'permission-denied'}})
        self.assertEqual((await self.result(12))['error']['code'], 'permission-denied')

    async def test_filtered_full_page(self):
        self.invoke(17, 'call', call('alice', input={'types': ['location', 'speech']}))
        request = await self.read()
        self.assertEqual(request['params']['arguments']['filter'], {
            'type': ['location', 'speech'], 'limit': 100, 'order': 'desc', 'time_match': 'starts_in',
        })
        rows = [dict(id=str(i), type='speech' if i % 2 else 'location', content='示例',
                     started_at='2026-01-02T03:00:00Z', ended_at=None) for i in range(100)]
        self.send(id=request['id'], result={'items': rows, 'next_cursor': 'next'})
        self.assertEqual((await self.result(17))['body'], {'items': rows, 'next_cursor': 'next', 'skipped': 0})

    async def test_rejects_unexported_and_untrusted_calls(self):
        for key, (fields, code) in enumerate([
            ({'method': 'edit'}, 'method-not-exported'), ({'subject': ''}, 'permission-denied'),
            ({'user_context': None}, 'permission-denied'), ({'input_file': {}}, 'invalid-input'),
            ({'output_file': {}}, 'invalid-input'), ({'input': {'user_context': 'fake'}}, 'invalid-input'),
        ], 2):
            self.invoke(key, 'call', call('alice', **fields))
            reply = await self.result(key)
            self.assertEqual(set(reply), {'error'})
            self.assertEqual(set(reply['error']), {'code', 'message'})
            self.assertEqual(reply['error']['code'], code)

    async def test_parent_cancellation_discards_late_callback(self):
        self.invoke(17, 'call', call('alice'))
        request = await self.read()
        self.send(method='tenon.cancel', params={'id': 17})
        cancel = await self.read()
        self.assertEqual(cancel['method'], 'tenon.cancel')
        self.assertEqual(cancel['params'], {'id': request['id']})
        self.send(id=request['id'], result={'items': [], 'next_cursor': None})
        self.invoke(18, 'describe', {})
        self.assertIn('frontend', await self.result(18))

    async def test_oversize_then_denial_and_rebind(self):
        for key, kind in [(17, 'input-too-large'), (18, 'permission-denied')]:
            self.invoke(key, 'call', call('alice'))
            req = await self.read()
            self.assertEqual(req['params']['parent_id'], key)
            query = req['params']['arguments']['filter']
            self.assertEqual(query['limit'], 100)
            self.send(id=req['id'], error={'code': -32020, 'message': 'secret', 'data': {'type': kind}})
            result = await self.result(key)
            self.assertNotIn('secret', str(result))
            self.assertEqual(result['error']['code'], kind)
        self.invoke(19, 'call', call('bob'))
        req = await self.read()
        self.send(method='tenon.services_changed', params=dict(VIEW, revision=2, bindings=[]))
        self.send(id=req['id'], result={'items': [], 'next_cursor': None})
        self.assertEqual((await self.result(19))['error']['code'], 'interrupted')

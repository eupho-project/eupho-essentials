import unittest
from unittest.mock import AsyncMock

from records import Rejected, browse


class ReaderTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.rpc = AsyncMock(return_value={'items': [], 'next_cursor': None})

    async def read(self, arguments):
        return await browse(arguments, parent_id=17, user_context='active', call_core=self.rpc)

    async def test_own_records_without_time_or_type_restrictions(self):
        self.assertEqual(await self.read({}), {'items': [], 'next_cursor': None})
        self.rpc.assert_awaited_once_with(
            parent_id=17, method='read_records',
            arguments={'user_context': 'active', 'filter': {
                'order': 'desc', 'time_match': 'starts_in', 'limit': 10,
            }},
        )

    async def test_projection_and_cursor(self):
        row = dict(id='r', type='new.type', content='正文', started_at='2026-02-01T16:00:00Z', ended_at=None)
        self.rpc.return_value = {
            'items': [dict(row, raw_data_id='x', data={'other': 2}, revision='rev')],
            'next_cursor': 'next',
        }
        date = {'start': '2026-02-01T16:00:00.000Z', 'end': '2026-02-02T16:00:00.000Z'}
        page = await self.read(dict(date, cursor='previous'))
        self.assertEqual(page, {'items': [row], 'next_cursor': 'next'})
        self.assertEqual(self.rpc.await_args.kwargs['arguments']['filter'],
                         dict(date, cursor='previous', order='desc', limit=10, time_match='starts_in'))

    async def test_denies_untrusted_inputs(self):
        for args in [{'user_id': 'other'}, {'user_context': 'x'}, {'parent_id': 4},
                     {'subject': 'x'}, {'method': 'delete'}, {'cursor': ''}, {'limit': 99},
                     {'start': 'today'}, {'start': '2026-02-01T16:00:00Z', 'end': '2026-02-03T16:00:00Z'}]:
            with self.assertRaisesRegex(Rejected, 'invalid-input'):
                await self.read(args)
        with self.assertRaisesRegex(Rejected, 'permission-denied'):
            await browse({}, parent_id=17, user_context='', call_core=self.rpc)
        self.rpc.assert_not_awaited()

    async def test_reduce_page_only_on_size_error(self):
        self.rpc.side_effect = [Rejected('input-too-large'), Rejected('permission-denied')]
        with self.assertRaisesRegex(Rejected, 'permission-denied'):
            await self.read({'cursor': 'position'})
        queries = [call.kwargs['arguments']['filter'] for call in self.rpc.await_args_list]
        self.assertEqual([q['limit'] for q in queries], [10, 5])
        self.assertTrue(all(q['cursor'] == 'position' for q in queries))

    async def test_bad_page_is_not_empty_success(self):
        for page in [{}, {'items': []}, {'items': [], 'next_cursor': 'loop'},
                     {'items': [{}], 'next_cursor': None}]:
            self.rpc.return_value = page
            with self.assertRaisesRegex(Rejected, 'invalid-page'):
                await self.read({})

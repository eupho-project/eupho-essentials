import unittest
from unittest.mock import AsyncMock

from records import SCAN_PAGES, Rejected, browse


class ReaderTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.rpc = AsyncMock(return_value={'items': [], 'next_cursor': None})

    async def read(self, arguments):
        return await browse(arguments, parent_id=17, user_context='active', call_core=self.rpc)

    async def test_own_records_without_time_or_type_restrictions(self):
        self.assertEqual(await self.read({}), {'items': [], 'next_cursor': None, 'skipped': 0})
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
        self.assertEqual(page, {'items': [row], 'next_cursor': 'next', 'skipped': 0})
        self.assertEqual(self.rpc.await_args.kwargs['arguments']['filter'],
                         dict(date, cursor='previous', order='desc', limit=10, time_match='starts_in'))

    async def test_denies_untrusted_inputs(self):
        for args in [{'user_id': 'other'}, {'user_context': 'x'}, {'parent_id': 4},
                     {'subject': 'x'}, {'method': 'delete'}, {'cursor': ''}, {'limit': 99},
                     {'base': 1}, {'base': 'true'}, {'base': None}, {'type': ['base']},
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

    @staticmethod
    def row(i, kind):
        return dict(id=str(i), type=kind, content='正文', started_at='2026-02-01T16:00:00Z', ended_at=None)

    def filters(self):
        return [call.kwargs['arguments']['filter'] for call in self.rpc.await_args_list]

    async def test_base_records_are_left_out_by_default_and_counted(self):
        note = self.row(2, 'note')
        self.rpc.return_value = {
            'items': [self.row(1, 'base'), note, self.row(3, 'base')], 'next_cursor': 'next',
        }
        self.assertEqual(await self.read({}), {'items': [note], 'next_cursor': 'next', 'skipped': 2})
        self.rpc.assert_awaited_once()
        self.assertNotIn('base', self.filters()[0])
        self.assertNotIn('type', self.filters()[0])

    async def test_base_records_are_kept_on_request(self):
        rows = [self.row(1, 'base'), self.row(2, 'note')]
        self.rpc.return_value = {'items': rows, 'next_cursor': None}
        self.assertEqual(await self.read({'base': True}),
                         {'items': rows, 'next_cursor': None, 'skipped': 0})
        self.assertEqual((await self.read({'base': False}))['skipped'], 1)
        self.assertTrue(all('base' not in q for q in self.filters()))

    async def test_page_of_only_base_records_reads_on_until_something_shows(self):
        note = self.row(9, 'note')
        self.rpc.side_effect = [
            {'items': [self.row(1, 'base')], 'next_cursor': 'two'},
            {'items': [self.row(2, 'base'), self.row(3, 'base')], 'next_cursor': 'three'},
            {'items': [self.row(4, 'base'), note], 'next_cursor': 'four'},
        ]
        self.assertEqual(await self.read({'cursor': 'one'}),
                         {'items': [note], 'next_cursor': 'four', 'skipped': 4})
        self.assertEqual([q['cursor'] for q in self.filters()], ['one', 'two', 'three'])

    async def test_only_base_records_to_the_end_is_an_empty_page_with_a_count(self):
        self.rpc.side_effect = [
            {'items': [self.row(1, 'base')], 'next_cursor': 'two'},
            {'items': [self.row(2, 'base')], 'next_cursor': None},
        ]
        self.assertEqual(await self.read({}), {'items': [], 'next_cursor': None, 'skipped': 2})

    async def test_reading_on_stops_after_a_fixed_number_of_core_pages(self):
        self.rpc.side_effect = [
            {'items': [self.row(i, 'base')], 'next_cursor': f'c{i}'} for i in range(SCAN_PAGES + 3)
        ]
        self.assertEqual(await self.read({}), {
            'items': [], 'next_cursor': f'c{SCAN_PAGES - 1}', 'skipped': SCAN_PAGES,
        })
        self.assertEqual(self.rpc.await_count, SCAN_PAGES)

    async def test_failure_while_reading_on_is_not_a_partial_page(self):
        self.rpc.side_effect = [
            {'items': [self.row(1, 'base')], 'next_cursor': 'two'}, Rejected('permission-denied'),
        ]
        with self.assertRaisesRegex(Rejected, 'permission-denied'):
            await self.read({})

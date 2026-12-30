import unittest
from unittest.mock import AsyncMock

from modules.records.records import Rejected, browse, histogram, record_types


class ReaderTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.rpc = AsyncMock(return_value={"items": [], "next_cursor": None})

    async def read(self, arguments):
        return await browse(arguments, parent_id=17, user_context="active", call_core=self.rpc)

    @staticmethod
    def row(i, kind):
        return {
            "id": str(i),
            "type": kind,
            "content": "正文",
            "started_at": "2026-02-01T16:00:00Z",
            "ended_at": None,
        }

    def filters(self):
        return [call.kwargs["arguments"]["filter"] for call in self.rpc.await_args_list]

    async def catalog(self, args):
        return await record_types(args, parent_id=17, user_context="active", call_core=self.rpc)

    async def test_catalog_pages_and_select_all(self):
        kinds = [f"kind_{i:03d}" for i in range(101)]
        self.rpc.side_effect = [
            {"items": kinds[:100], "next_cursor": "catalog-next"},
            {"items": kinds[100:], "next_cursor": None},
            {"items": [], "next_cursor": None},
        ]
        first = await self.catalog({})
        second = await self.catalog({"cursor": first["next_cursor"]})
        await self.read({"types": first["items"] + second["items"]})
        self.assertEqual(self.filters()[:2], [{"limit": 100}, {"limit": 100, "cursor": "catalog-next"}])
        self.assertEqual(self.filters()[2]["type"], kinds)
        self.assertNotIn("cursor", self.filters()[2])

    async def test_catalog_rejects_untrusted_inputs_and_missing_identity(self):
        for args in [
            None,
            {"user_id": 9},
            {"user_context": "x"},
            {"limit": 99},
            {"start": "x"},
            {"types": ["base"]},
            {"cursor": ""},
            {"cursor": 1},
            {"cursor": "x" * 385},
        ]:
            with self.assertRaisesRegex(Rejected, "invalid-input"):
                await self.catalog(args)
        with self.assertRaisesRegex(Rejected, "permission-denied"):
            await record_types({}, parent_id=17, user_context="", call_core=self.rpc)
        self.rpc.assert_not_awaited()

    async def test_invalid_catalog_is_not_an_empty_catalog(self):
        self.assertEqual(await self.catalog({}), {"items": [], "next_cursor": None})
        for page in [
            {},
            {"items": ["x"]},
            {"items": [], "next_cursor": "x"},
            {"items": ["a"], "next_cursor": "same"},
            {"items": ["a", "a"], "next_cursor": None},
            {"items": ["b", "a"], "next_cursor": None},
            {"items": ["<tag>"], "next_cursor": None},
            {"items": [1], "next_cursor": None},
            {"items": ["a"] * 101, "next_cursor": None},
        ]:
            self.rpc.return_value = page
            with self.assertRaisesRegex(Rejected, "invalid-page"):
                await self.catalog({"cursor": "same"})

    async def test_default_full_page_excludes_base_before_paging(self):
        rows = [self.row(i, "future_type") for i in range(100)]
        self.rpc.return_value = {"items": rows, "next_cursor": "next"}
        self.assertEqual(await self.read({}), {"items": rows, "next_cursor": "next", "skipped": 0})
        self.rpc.assert_awaited_once_with(
            parent_id=17,
            method="read_records",
            arguments={
                "user_context": "active",
                "filter": {
                    "order": "desc",
                    "time_match": "starts_in",
                    "limit": 100,
                    "exclude_type": ["base"],
                },
            },
        )

    async def test_complete_acf_only_adds_a_reading_hint(self):
        rows, expected = [], []
        for role, speaker in [("assistant", "助手"), ("user", "用户")]:
            body = "## 标题\n\n  **正文**\n"
            prefix = f"{speaker}（1/1）："
            row = dict(self.row(role, "ai_message"), content=prefix + body)
            data = {
                "role": role,
                "speaker": speaker,
                "body": body,
                "segment_index": 1,
                "segment_count": 1,
                "conversation": {"id": "private"},
                "parts": [{"asset_id": "private"}],
            }
            rows.append(dict(row, format="acf.message.v1", data=data))
            expected.append(dict(row, message={"role": role, "prefix": prefix}))
        self.rpc.return_value = {"items": rows, "next_cursor": None}
        self.assertEqual((await self.read({}))["items"], expected)
        self.rpc.assert_awaited_once()

    async def test_unrecognized_incomplete_or_inconsistent_messages_stay_plain(self):
        row = dict(self.row(1, "ai_message"), content="助手（1/1）：# 原文")
        data = {
            "role": "assistant",
            "speaker": "助手",
            "body": "# 原文",
            "segment_index": 1,
            "segment_count": 1,
        }
        source = dict(row, format="acf.message.v1", data=data)
        cases = [
            row,
            dict(source, type="note"),
            dict(source, format="acf.message.v2"),
            dict(source, content="助手（1/2）：# 原文", data=dict(data, segment_count=2)),
            dict(source, data=None),
            dict(source, data=[]),
        ]
        for change in [
            {"role": "user"},
            {"role": []},
            {"speaker": "用户"},
            {"body": "other"},
            {"segment_index": True},
            {"segment_count": 1.0},
            {"segment_count": 2},
        ]:
            cases.append(dict(source, data=dict(data, **change)))
        self.rpc.return_value = {"items": cases, "next_cursor": None}
        self.assertEqual((await self.read({}))["items"], [{k: case[k] for k in row} for case in cases])

    async def test_multiselect_short_page_keeps_cursor_and_scope(self):
        row = self.row(1, "speech")
        other = self.row(2, "new_type")
        self.rpc.side_effect = [
            {
                "items": [dict(row, raw_data_id="x", data={"other": 2}, revision="rev")],
                "next_cursor": "next",
            },
            {"items": [other], "next_cursor": None},
        ]
        date = {"start": "2026-02-01T16:00:00.000Z", "end": "2026-02-02T16:00:00.000Z"}
        args = dict(date, types=["speech", "new_type", "speech"])
        page = await self.read(args)
        self.assertEqual(page, {"items": [row], "next_cursor": "next", "skipped": 0})
        self.assertEqual((await self.read(dict(args, cursor=page["next_cursor"])))["items"], [other])
        query = dict(date, order="desc", limit=100, time_match="starts_in", type=["new_type", "speech"])
        self.assertEqual(self.filters(), [query, dict(query, cursor="next")])

    async def test_denies_untrusted_inputs(self):
        for args in [
            {"user_id": "other"},
            {"user_context": "x"},
            {"parent_id": 4},
            {"subject": "x"},
            {"method": "delete"},
            {"cursor": ""},
            {"limit": 99},
            {"base": True},
            {"base": False},
            {"type": ["base"]},
            {"exclude_type": ["speech"]},
            {"base": True, "types": ["note"]},
            {"start": "today"},
            {"start": "2026-02-01T16:00:00Z", "end": "2026-02-03T16:00:00Z"},
        ]:
            with self.assertRaisesRegex(Rejected, "invalid-input"):
                await self.read(args)
        for kinds in [
            None,
            [],
            "speech",
            [True],
            [{}],
            ["a" * 65],
            ["new.type"],
            ["XX"],
            ["a__b"],
            [""],
            ["a", "b "],
        ]:
            with self.assertRaisesRegex(Rejected, "invalid-input"):
                await self.read({"types": kinds})
        with self.assertRaisesRegex(Rejected, "permission-denied"):
            await browse({}, parent_id=17, user_context="", call_core=self.rpc)
        self.rpc.assert_not_awaited()

    async def test_single_oversized_record_is_not_retried(self):
        self.rpc.side_effect = Rejected("input-too-large")
        with self.assertRaisesRegex(Rejected, "input-too-large"):
            await self.read({"cursor": "position"})
        self.rpc.assert_awaited_once()

    async def test_bad_page_is_not_empty_success(self):
        for page in [
            {},
            {"items": []},
            {"items": [], "next_cursor": "loop"},
            {"items": [self.row(0, "note")] * 101, "next_cursor": None},
            {"items": [self.row(0, "base")], "next_cursor": None},
            {"items": [{}], "next_cursor": None},
        ]:
            self.rpc.return_value = page
            with self.assertRaisesRegex(Rejected, "invalid-page"):
                await self.read({})
        self.rpc.return_value = {"items": [self.row(0, "note")], "next_cursor": None}
        with self.assertRaisesRegex(Rejected, "invalid-page"):
            await self.read({"types": ["speech"]})

    async def test_base_is_a_regular_type_in_single_and_multiple_selections(self):
        rows = [self.row(1, "base"), self.row(2, "note")]
        self.rpc.side_effect = [
            {"items": rows, "next_cursor": None},
            {"items": rows[:1], "next_cursor": None},
        ]
        self.assertEqual((await self.read({"types": ["note", "base"]}))["items"], rows)
        self.assertEqual((await self.read({"types": ["base"]}))["items"], rows[:1])
        self.assertEqual(self.filters()[0]["type"], ["base", "note"])
        self.assertEqual(self.filters()[1]["type"], ["base"])
        self.assertTrue(all("exclude_type" not in q for q in self.filters()))

    async def test_no_upload_probe_for_filtered_empty_or_last_page(self):
        for args in [{"types": ["location"]}, {"types": ["base"]}, {"cursor": "c"}]:
            self.assertEqual(await self.read(args), {"items": [], "next_cursor": None, "skipped": 0})
        self.assertEqual(self.rpc.await_count, 3)

    async def test_base_only_empty_state_uses_one_bounded_probe(self):
        day = {"start": "2026-02-01T16:00:00Z", "end": "2026-02-02T16:00:00Z"}
        for cursor in [None, "more"]:
            self.rpc.side_effect = [
                {"items": [], "next_cursor": None},
                {"items": [self.row(1, "base"), self.row(2, "base")], "next_cursor": cursor},
            ]
            result = await self.read(day)
            self.assertEqual(result["items"], [])
            self.assertEqual(result["skipped"], 2)
            self.assertEqual(result.get("at_least", False), bool(cursor))
            self.assertIsNone(result["next_cursor"])
            self.assertEqual(
                self.filters()[-1],
                dict(day, type=["base"], time_match="starts_in", order="desc", limit=100),
            )
        self.assertEqual(self.rpc.await_count, 4)

    async def test_revoked_before_probe_is_not_empty_success(self):
        self.rpc.side_effect = [{"items": [], "next_cursor": None}, Rejected("permission-denied")]
        with self.assertRaisesRegex(Rejected, "permission-denied"):
            await self.read({})

    async def test_split_page_bounds_and_cursors(self):
        day = {"start": "2026-03-08T05:00:00Z", "end": "2026-03-09T04:00:00Z"}
        pivot = "2026-03-08T13:00:00Z"
        common = {"time_match": "starts_in", "limit": 100, "exclude_type": ["base"]}
        for scope in [day, {}]:
            for side in ["before", "after"]:
                args = dict(scope, pivot=pivot, side=side, cursor=side)
                await self.read(args)
                query = dict(common, **scope, cursor=side)
                if side == "before":
                    query.update(end=pivot, order="desc")
                else:
                    query.update(start=pivot, order="asc")
                self.assertEqual(self.filters()[-1], query)
        self.assertEqual((await self.read(dict(day, pivot=day["start"], side="before")))["items"], [])
        await self.read(dict(day, pivot=day["start"], side="after"))
        self.assertEqual(self.rpc.await_count, 5)  # No base probe on empty arms.
        for invalid in [
            {"pivot": pivot},
            {"side": "before"},
            {"pivot": pivot, "side": "asc"},
            {"pivot": day["end"], "side": "after"},
            {"pivot": 0, "side": "before"},
            {"pivot": "2026-03-08T04:59:59Z", "side": "before"},
        ]:
            with self.assertRaisesRegex(Rejected, "invalid-input"):
                await self.read(dict(day, **invalid))
        self.assertEqual(self.rpc.await_count, 5)

    async def distribution(self, args):
        return await histogram(args, parent_id=19, user_context="scope", call_core=self.rpc)

    async def test_histogram_day_lengths_and_type_scope(self):
        for hours in [23, 24, 25]:
            day = {"start": "2026-01-01T01:00:00.000Z", "end": f"2026-01-02T0{hours - 23}:00:00Z"}
            counts = [0] * (hours * 60)
            counts[-1] = 15
            self.rpc.return_value = dict(
                day,
                start="2026-01-01T01:00:00.000000Z",
                counts=counts,
                total=15,
                interval_seconds=60,
                private="hidden",
            )
            self.assertEqual(await self.distribution(day), {"counts": counts, "total": 15})
            self.rpc.assert_awaited_with(
                parent_id=19,
                method="record_histogram",
                arguments={
                    "user_context": "scope",
                    "filter": dict(
                        day, time_match="starts_in", interval_seconds=60, exclude_type=["base"]
                    ),
                },
            )
            await self.distribution(dict(day, types=["new_type", "base", "new_type"]))
            self.assertEqual(
                self.filters()[-1],
                dict(day, time_match="starts_in", interval_seconds=60, type=["base", "new_type"]),
            )

    async def test_reject_invalid_histogram_inputs_and_partial_results(self):
        window = {"start": "2026-01-01T00:00:00Z", "end": "2026-01-01T00:01:01Z"}
        for args in [
            None,
            {},
            {"start": window["start"]},
            dict(window, types=[]),
            dict(window, cursor="x"),
            dict(window, interval_seconds=5),
            dict(window, user_context="other"),
        ]:
            with self.assertRaisesRegex(Rejected, "invalid-input"):
                await self.distribution(args)
        with self.assertRaisesRegex(Rejected, "permission-denied"):
            await histogram(window, parent_id=19, user_context="", call_core=self.rpc)
        self.rpc.assert_not_awaited()
        good = dict(window, interval_seconds=60, total=1, counts=[0, 1])
        for patch in [
            {"counts": [1]},
            {"counts": [True, 0]},
            {"counts": [-1, 2]},
            {"total": True},
            {"total": 0},
            {"interval_seconds": 30},
            {"start": window["end"]},
            {"end": "bad"},
        ]:
            self.rpc.return_value = dict(good, **patch)
            with self.assertRaisesRegex(Rejected, "invalid-page"):
                await self.distribution(window)

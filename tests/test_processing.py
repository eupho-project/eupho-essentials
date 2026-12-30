"""Pure tests of the page ↔ Core 3.1 boundary, with synthetic data only."""

import unittest
from uuid import uuid7

from modules.processing.processing import Rejected, project, request

RAW = str(uuid7())
TASK = str(uuid7())
PROCESSOR = "example.samples.text_count"
NOW = "2026-12-21T01:02:00.000000Z"
ROW = {
    "id": TASK,
    "raw_data_id": RAW,
    "processor": PROCESSOR,
    "processor_version": "0.3.0",
    "status": "queued",
    "attempts": 0,
    "result_count": None,
    "failure": None,
    "created_at": NOW,
    "updated_at": NOW,
}
RULE = {
    "type": "text",
    "formats": ["example.note.v1"],
    "unformatted": False,
    "media_types": ["text/plain"],
}
OUTPUT = {"type": "word_count", "format": "example.words.v1", "evidence": "computed"}
ENTRY = {
    "id": PROCESSOR,
    "name": "字数",
    "version": "0.3.0",
    "inputs": [RULE],
    "outputs": [OUTPUT],
    "granted_inputs": [{"type": "text", "unformatted": True}],
    "input_confirmation_required": True,
}


def page(rows, cursor=None):
    return {"items": rows, "next_cursor": cursor}


class RequestTests(unittest.TestCase):
    def test_task_filters_are_bound_to_page(self):
        args = {
            "status": ["partial", "failed", "partial"],
            "processor": PROCESSOR,
            "raw_data_id": RAW,
            "sort_by": "created_at",
            "cursor": "opaque==",
        }
        self.assertEqual(
            request("tasks", args),
            (
                "read_processing",
                {
                    "filter": dict(
                        args,
                        limit=40,
                        order="desc",
                        status=["partial", "failed"],
                    )
                },
            ),
        )
        self.assertEqual(
            request("tasks", {}),
            (
                "read_processing",
                {
                    "filter": {
                        "limit": 40,
                        "sort_by": "updated_at",
                        "order": "desc",
                    }
                },
            ),
        )
        self.assertEqual(request("processors", {}), ("read_processors", {"filter": {"limit": 100}}))

    def test_rejects_unknown_keys_and_non_object_input(self):
        for method, valid in [
            ("tasks", {}),
            ("processors", {}),
            ("detail", {"processing_id": TASK}),
            ("source", {"raw_data_id": RAW}),
        ]:
            for key in [
                "user_id",
                "subject",
                "user_context",
                "parent_id",
                "method",
                "request",
                "filter",
                "binding",
                "order",
                "limit",
                "processor_version",
                "policy_revision",
            ]:
                with (
                    self.subTest(method=method, key=key),
                    self.assertRaisesRegex(Rejected, "invalid-input"),
                ):
                    request(method, {**valid, key: "private"})
            for value in (None, False, [], "", 1):
                with self.assertRaisesRegex(Rejected, "invalid-input"):
                    request(method, value)

    def test_uuid7_only_and_exact_detail_keys(self):
        for method, key in [
            ("tasks", "raw_data_id"),
            ("source", "raw_data_id"),
            ("detail", "processing_id"),
        ]:
            for value in [
                None,
                {},
                7,
                "",
                "123",
                RAW.replace("-", ""),
                "019b0000-0000-4000-8000-000000000012",
                "019B0000-0000-7000-8000-000000000012",
                "019b0000-0000-7000-1000-000000000012",
            ]:
                with self.assertRaisesRegex(Rejected, "invalid-input"):
                    request(method, {key: value})
        for method, args in [
            ("source", {}),
            ("detail", {}),
            ("source", {"processing_id": TASK}),
            ("detail", {"raw_data_id": RAW}),
            ("processors", {"processor": PROCESSOR}),
        ]:
            with self.assertRaisesRegex(Rejected, "invalid-input"):
                request(method, args)

    def test_filters_reject_invalid_types_and_broadening(self):
        for module in [
            None,
            "x",
            "a.b",
            "a.b.c.d",
            "a.b.c__d",
            "a.B.c",
            "a.b-c.d",
            "a.b." + "d" * 191,
            {},
        ]:
            for method, key in [("tasks", "processor"), ("processors", "cursor")]:
                with self.assertRaisesRegex(Rejected, "invalid-input"):
                    request(method, {key: module})
        for key, values in {
            "status": [None, [], "running", [False], [{}], ["queued", "unknown"], ["failed"] * 101],
            "sort_by": ["id", "started_at", None, [], False],
            "cursor": [None, "", " ", "x\n", "字", {}, "x" * 257],
        }.items():
            for value in values:
                with (
                    self.subTest(key=key, value=value),
                    self.assertRaisesRegex(Rejected, "invalid-input"),
                ):
                    request("tasks", {key: value})


class ProjectionTests(unittest.TestCase):
    def test_full_and_short_task_pages_and_last_page(self):
        rows = [dict(ROW, id=str(uuid7())) for _ in range(40)]
        for count, cursor in [(40, "more"), (1, "short"), (0, None)]:
            source = page(
                [dict(r, user_id="private", request_id="secret") for r in rows[:count]], cursor
            )
            self.assertEqual(project("tasks", {}, source), page(rows[:count], cursor))

    def test_task_status_fields_do_not_leak_into_other_states(self):
        for row in [
            ROW,
            dict(ROW, status="running", attempts=1),
            dict(ROW, status="cancelled"),
            dict(ROW, status="failed", attempts=1, failure="interrupted"),
            dict(ROW, status="succeeded", attempts=2, result_count=0),
        ]:
            extra = dict(row, token="secret", partial={}, rejection={})
            self.assertEqual(project("detail", {"processing_id": TASK}, extra), row)
            self.assertEqual(project("tasks", {"status": [row["status"]]}, page([extra])), page([row]))

    def test_rejection_preserves_public_text_only(self):
        rejection = {"reason": "unsupported", "message": "示例 <b>只作文本</b>"}
        row = dict(ROW, status="rejected", attempts=1, rejection=rejection)
        extra = dict(row, rejection=dict(rejection, internal="private"))
        self.assertEqual(project("tasks", {}, page([extra])), page([row]))
        self.assertEqual(project("detail", {"processing_id": TASK}, extra), row)

    def test_partial_counts_and_gaps_are_not_record_counts(self):
        summary = {"succeeded_units": 4, "failed_units": 131, "gaps_truncated": True}
        row = dict(ROW, status="partial", attempts=1, result_count=0, partial=summary)
        gaps = [{"start_ms": i, "end_ms": i + 1, "reason": "timeout"} for i in range(128)]
        extra = dict(
            row, partial=dict(summary, private="diagnostics", gaps=[dict(g, token="x") for g in gaps])
        )
        self.assertEqual(project("tasks", {}, page([extra])), page([row]))
        self.assertEqual(
            project("detail", {"processing_id": TASK}, extra),
            dict(row, partial=dict(summary, gaps=gaps)),
        )
        with self.assertRaisesRegex(Rejected, "interrupted"):
            project("detail", {"processing_id": TASK}, row)

    def test_directory_preserves_rules_and_omits_revision(self):
        rows = [dict(ENTRY, id=f"example.samples.p{i:03}") for i in range(100)]
        rows[0].update(description="公开说明", granted_inputs=[], input_confirmation_required=False)
        extra = [dict(r, role="processor", policy_revision="private", has_settings=True) for r in rows]
        cursor = rows[-1]["id"]
        self.assertEqual(project("processors", {}, page(extra, cursor)), page(rows, cursor))
        self.assertEqual(project("processors", {"cursor": cursor}, page([])), page([]))

    def test_source_excludes_collection_and_device_details(self):
        data = {
            "id": RAW,
            "type": "audio",
            "started_at": NOW,
            "ended_at": None,
            "file_name": "示例.wav",
            "file_size_bytes": 17,
            "media_type": "audio/wav",
        }
        extra = dict(
            data,
            capture_device_id="device",
            source_id="secret",
            sha256="digest",
            capture_note="private",
            user_id=1,
            path="/private",
            format="example.note.v1",
        )
        self.assertEqual(project("source", {"raw_data_id": RAW}, extra), data)
        with self.assertRaisesRegex(Rejected, "interrupted"):
            project("source", {"raw_data_id": str(uuid7())}, extra)

    def test_malformed_results_and_filter_mismatch_fail_closed(self):
        for method, args, result in [
            ("tasks", {}, {}),
            ("tasks", {}, {"items": []}),
            ("tasks", {}, page([], "more")),
            ("tasks", {}, page([ROW] * 41)),
            ("tasks", {}, page([{}])),
            ("tasks", {"cursor": "loop"}, page([ROW], "loop")),
            ("tasks", {"status": ["failed"]}, page([ROW])),
            ("tasks", {"processor": "example.other.main"}, page([ROW])),
            ("tasks", {"raw_data_id": str(uuid7())}, page([ROW])),
            ("detail", {"processing_id": str(uuid7())}, ROW),
            ("detail", {"processing_id": TASK}, dict(ROW, status="succeeded", result_count=True)),
            ("processors", {}, page([ENTRY] * 101)),
            ("processors", {}, page([ENTRY], "wrong")),
            ("processors", {}, page([dict(ENTRY, outputs=["text"])])),
            ("processors", {}, page([dict(ENTRY, granted_inputs=None)])),
        ]:
            with (
                self.subTest(method=method, args=args),
                self.assertRaisesRegex(Rejected, "interrupted"),
            ):
                project(method, args, result)

"""WebView queries and public projections for eupho.context 3.1.

Adapted from eupho-records 4c3cc8c (Apache-2.0). No account state or I/O here:
only the runtime can attach a Core-issued context and a Tenon parent ID.
"""

import re

PERMISSIONS = {
    "tasks": "processing.read",
    "detail": "processing.read",
    "processors": "processing.read",
    "source": "raw_data.read_metadata",
}
TASK_LIMIT = 40
PROCESSOR_LIMIT = 100
STATUSES = ("queued", "running", "succeeded", "partial", "failed", "cancelled", "rejected")
UUID7 = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
SEGMENT = r"[a-z][a-z0-9]*(?:_[a-z0-9]+)*"
MODULE_ID = re.compile(rf"{SEGMENT}\.{SEGMENT}\.{SEGMENT}")


class Rejected(Exception):
    """Only fixed error codes may cross the runtime boundary."""


def _uuid(value):
    return isinstance(value, str) and UUID7.fullmatch(value)


def _module(value):
    return isinstance(value, str) and len(value) <= 194 and MODULE_ID.fullmatch(value)


def _cursor(value):
    return (
        isinstance(value, str)
        and 0 < len(value) <= 256
        and value.isascii()
        and value.isprintable()
        and value.strip() == value
    )


def request(method, args):
    """Map one business call to exactly one read, without credentials."""
    if not isinstance(args, dict):
        raise Rejected("invalid-input")
    if method == "detail" and set(args) == {"processing_id"} and _uuid(args["processing_id"]):
        return "get_processing", {"processing_id": args["processing_id"]}
    if method == "source" and set(args) == {"raw_data_id"} and _uuid(args["raw_data_id"]):
        return "get_raw_data", {"raw_data_id": args["raw_data_id"]}
    if method == "processors" and not args.keys() - {"cursor"}:
        if "cursor" in args and not _module(args["cursor"]):
            raise Rejected("invalid-input")
        return "read_processors", {"filter": {"limit": PROCESSOR_LIMIT, **args}}
    if method != "tasks" or args.keys() - {"status", "processor", "sort_by", "cursor", "raw_data_id"}:
        raise Rejected("invalid-input")
    query = {"limit": TASK_LIMIT, "order": "desc", "sort_by": "updated_at", **args}
    if (
        query["sort_by"] not in ("updated_at", "created_at")
        or "cursor" in query
        and not _cursor(query["cursor"])
        or "processor" in query
        and not _module(query["processor"])
        or "raw_data_id" in query
        and not _uuid(query["raw_data_id"])
    ):
        raise Rejected("invalid-input")
    if "status" in query:
        status = query["status"]
        if (
            not isinstance(status, list)
            or not 1 <= len(status) <= 100
            or any(item not in STATUSES for item in status)
        ):
            raise Rejected("invalid-input")
        query["status"] = list(dict.fromkeys(status))
    return "read_processing", {"filter": query}


def _check(condition):
    # A malformed upstream result is never an empty history or a public diagnostic.
    if not condition:
        raise Rejected("interrupted")


def _text(value):
    return isinstance(value, str) and bool(value.strip())


def _count(value):
    return type(value) is int and value >= 0


def _fields(row, *keys):
    _check(isinstance(row, dict) and row.keys() >= set(keys))
    return {k: row[k] for k in keys}


def _partial(row, detail):
    view = _fields(row, "succeeded_units", "failed_units", "gaps_truncated")
    for key in ("succeeded_units", "failed_units"):
        _check(_count(view[key]) and view[key] > 0)
    _check(type(view["gaps_truncated"]) is bool)
    if detail:
        gaps = row.get("gaps")
        _check(isinstance(gaps, list) and len(gaps) <= min(128, view["failed_units"]))
        view["gaps"] = []
        previous = 0
        for item in gaps:
            gap = _fields(item, "start_ms", "end_ms", "reason")
            _check(
                _count(gap["start_ms"])
                and _count(gap["end_ms"])
                and _text(gap["reason"])
                and previous <= gap["start_ms"] < gap["end_ms"]
            )
            previous = gap["end_ms"]
            view["gaps"].append(gap)
    return view


def _task(row, *, detail=False):
    view = _fields(
        row,
        "id",
        "raw_data_id",
        "processor",
        "processor_version",
        "created_at",
        "updated_at",
        "attempts",
        "status",
        "result_count",
        "failure",
    )
    _check(_uuid(view["id"]) and _uuid(view["raw_data_id"]) and _count(view["attempts"]))
    _check(all(_text(view[k]) for k in ("processor", "processor_version", "created_at", "updated_at")))
    status = view["status"]
    _check(status in STATUSES)
    _check(
        _count(view["result_count"])
        if status in ("succeeded", "partial")
        else view["result_count"] is None
    )
    _check(_text(view["failure"]) if status == "failed" else view["failure"] is None)
    if status == "partial":
        view["partial"] = _partial(row.get("partial"), detail)
    if status == "rejected":
        rejection = _fields(row.get("rejection"), "reason", "message")
        _check(_text(rejection["reason"]) and _text(rejection["message"]))
        view["rejection"] = rejection
    return view


def _source(row):
    view = _fields(
        row, "id", "type", "file_name", "started_at", "ended_at", "file_size_bytes", "media_type"
    )
    _check(_text(view["type"]) and _text(view["started_at"]) and _count(view["file_size_bytes"]))
    for key in ("file_name", "ended_at", "media_type"):
        _check(view[key] is None or _text(view[key]))
    return view


def _rule(rule, *, output):
    view = _fields(rule, "type")
    _check(_text(view["type"]))
    if output:
        _check(_text(rule.get("evidence")))
        view["evidence"] = rule["evidence"]
        if "format" in rule:
            _check(_text(rule["format"]))
            view["format"] = rule["format"]
    else:
        if "unformatted" in rule:
            _check(type(rule["unformatted"]) is bool)
            view["unformatted"] = rule["unformatted"]
        for key in ("formats", "media_types"):
            if key in rule:
                _check(isinstance(rule[key], list) and all(map(_text, rule[key])))
                view[key] = rule[key]
    return view


def _processor(row):
    view = _fields(row, "id", "name", "version", "input_confirmation_required")
    _check(_module(view["id"]) and _text(view["name"]) and _text(view["version"]))
    _check(type(view["input_confirmation_required"]) is bool)
    if "description" in row:
        _check(isinstance(row["description"], str))
        view["description"] = row["description"]
    for key in ("inputs", "outputs", "granted_inputs"):
        rules = row.get(key)
        _check(isinstance(rules, list))
        view[key] = [_rule(rule, output=key == "outputs") for rule in rules]
    return view


def project(method, args, result):
    """Return only the fields for this method, never another user's call context."""
    if method == "source":
        view = _source(result)
        _check(view["id"] == args["raw_data_id"])
        return view
    if method == "detail":
        view = _task(result, detail=True)
        _check(view["id"] == args["processing_id"])
        return view

    _check(method in ("tasks", "processors"))
    tasks = method == "tasks"
    page = _fields(result, "items", "next_cursor")
    rows, cursor = page["items"], page["next_cursor"]
    _check(isinstance(rows, list) and len(rows) <= (TASK_LIMIT if tasks else PROCESSOR_LIMIT))
    if cursor is not None:
        # Core may return a short page to stay under its 768 KiB byte budget.
        _check(
            rows and cursor != args.get("cursor") and (_cursor(cursor) if tasks else _module(cursor))
        )
    if tasks:
        page["items"] = [_task(row) for row in rows]
        for row in page["items"]:
            _check("status" not in args or row["status"] in args["status"])
            for key in ("raw_data_id", "processor"):
                _check(key not in args or row[key] == args[key])
    else:
        page["items"] = [_processor(row) for row in rows]
        if cursor is not None:
            _check(cursor == page["items"][-1]["id"] and cursor > args.get("cursor", ""))
    return page

"""Read-only Eupho Records business method. No HTTP, credentials or storage.

The trusted runtime must bind a fresh eupho.context 3.0 transport per invocation.
It selects the Core binding, enforces the parent deadline and maps RPC rejections.
"""

from datetime import datetime, timedelta


class Rejected(Exception):
    """A stable rejection code, never the upstream payload."""


def _filter(arguments):
    if not isinstance(arguments, dict) or arguments.keys() - {'start', 'end', 'cursor'}:
        raise Rejected('invalid-input')
    query = {'time_match': 'starts_in', 'order': 'desc', 'limit': 10}
    if 'start' in arguments or 'end' in arguments:
        try:
            bounds = [arguments[name] for name in ('start', 'end')]
            if not all(isinstance(s, str) and s.endswith('Z') and 'T' in s for s in bounds):
                raise ValueError
            start, end = map(datetime.fromisoformat, bounds)
        except (KeyError, ValueError):
            raise Rejected('invalid-input') from None
        if not timedelta(0) < end - start <= timedelta(hours=26):
            raise Rejected('invalid-input')
        query.update(start=bounds[0], end=bounds[1])
    if 'cursor' in arguments:
        cursor = arguments['cursor']
        if not isinstance(cursor, str) or not 0 < len(cursor) <= 256:
            raise Rejected('invalid-input')
        query['cursor'] = cursor
    return query


def _reading_view(record):
    if not isinstance(record, dict):
        raise Rejected('invalid-page')
    fields = ('id', 'type', 'content', 'started_at')
    if not all(isinstance(record.get(k), str) and record[k] for k in fields):
        raise Rejected('invalid-page')
    if 'ended_at' not in record or not isinstance(record['ended_at'], (str, type(None))):
        raise Rejected('invalid-page')
    return {k: record[k] for k in (*fields, 'ended_at')}


async def browse(arguments, *, parent_id, user_context, call_core):
    """Return one page. Only `arguments` comes from the WebView.

    `call_core` is a trusted, bound Tenon call; it raises Rejected(code) on failure.
    `parent_id` and `user_context` are from the active, authorized Core invocation.
    """
    if (type(parent_id) is not int or parent_id <= 0 or
            not isinstance(user_context, str) or not user_context.strip()):
        raise Rejected('permission-denied')
    query = _filter(arguments)
    while True:
        try:
            page = await call_core(
                method='read_records', parent_id=parent_id,
                arguments={'user_context': user_context, 'filter': dict(query)},
            )
            break
        except Rejected as exc:
            # Core limits the encoded callback page, including structured data.
            # Retry only an explicitly oversized read, keeping scope and cursor.
            if str(exc) != 'input-too-large' or query['limit'] == 1:
                raise
            query['limit'] //= 2
    if not isinstance(page, dict) or not isinstance(page.get('items'), list):
        raise Rejected('invalid-page')
    rows = page['items']
    if len(rows) > query['limit'] or 'next_cursor' not in page:
        raise Rejected('invalid-page')
    cursor = page['next_cursor']
    if cursor is not None and (not isinstance(cursor, str) or not 0 < len(cursor) <= 256
                               or not rows or cursor == query.get('cursor')):
        raise Rejected('invalid-page')
    return {'items': [_reading_view(r) for r in rows], 'next_cursor': cursor}

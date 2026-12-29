"""Read-only Eupho Records business method. No HTTP, credentials or storage.

The trusted runtime must bind a fresh eupho.context 3.0 transport per invocation.
It selects the Core binding, enforces the parent deadline and maps RPC rejections.
"""

import re
from datetime import datetime, timedelta

PAGE_SIZE = 100
DATA_TYPE = re.compile(r'[a-z][a-z0-9]*(?:_[a-z0-9]+)*')


class Rejected(Exception):
    """A stable rejection code, never the upstream payload."""


def _filter(arguments):
    if not isinstance(arguments, dict) or arguments.keys() - {'start', 'end', 'cursor', 'base', 'types'}:
        raise Rejected('invalid-input')
    if type(arguments.get('base', False)) is not bool:
        raise Rejected('invalid-input')
    query = {'time_match': 'starts_in', 'order': 'desc', 'limit': PAGE_SIZE}
    if 'types' in arguments:
        kinds = arguments['types']
        if ('base' in arguments or not isinstance(kinds, list) or not 1 <= len(kinds) <= 100
                or not all(isinstance(k, str) and len(k) <= 64 and DATA_TYPE.fullmatch(k) for k in kinds)):
            raise Rejected('invalid-input')
        query['type'] = sorted(set(kinds))
    elif not arguments.get('base'):
        query['exclude_type'] = ['base']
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

    Select explicit types, or browse all types (excluding base by default).

    `call_core` is a trusted, bound Tenon call; it raises Rejected(code) on failure.
    `parent_id` and `user_context` are from the active, authorized Core invocation.
    """
    if (type(parent_id) is not int or parent_id <= 0 or
            not isinstance(user_context, str) or not user_context.strip()):
        raise Rejected('permission-denied')
    query = _filter(arguments)
    rows, cursor = await _page(query, parent_id, user_context, call_core)
    result = {'items': rows, 'next_cursor': cursor, 'skipped': 0}
    # Preserve the upload-only empty state without scanning a user's entire history.
    # The count probe is independent of the reading cursor and never returns text.
    if not rows and 'cursor' not in query and 'exclude_type' in query:
        uploads = dict(query, type=['base'])
        del uploads['exclude_type']
        base_rows, more = await _page(uploads, parent_id, user_context, call_core)
        result['skipped'] = len(base_rows)
        if more:
            result['at_least'] = True
    return result


async def _page(query, parent_id, user_context, call_core):
    # Core cuts pages at the byte budget. A single oversized row cannot be
    # recovered by reducing the limit, and a short page may still have a cursor.
    page = await call_core(
        method='read_records', parent_id=parent_id,
        arguments={'user_context': user_context, 'filter': query},
    )
    if not isinstance(page, dict) or not isinstance(page.get('items'), list):
        raise Rejected('invalid-page')
    rows = page['items']
    if len(rows) > query['limit'] or 'next_cursor' not in page:
        raise Rejected('invalid-page')
    cursor = page['next_cursor']
    if cursor is not None and (not isinstance(cursor, str) or not 0 < len(cursor) <= 256
                               or not rows or cursor == query.get('cursor')):
        raise Rejected('invalid-page')
    views = [_reading_view(r) for r in rows]
    for row in views:
        if (('type' in query and row['type'] not in query['type'])
                or row['type'] in query.get('exclude_type', ())):
            raise Rejected('invalid-page')
    return views, cursor

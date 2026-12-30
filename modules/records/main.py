"""Records exports. Only this module can request records.read."""

from . import records

METHODS = {
    "browse": records.browse,
    "histogram": records.histogram,
    "record_types": records.record_types,
}
PERMISSIONS = {name: "records.read" for name in METHODS}
MESSAGES = {
    "permission-denied": "请检查登录状态与读取权限",
    "invalid-input": "查询范围或游标无效",
    "method-not-exported": "不支持此操作",
    "input-too-large": "记录过大，无法显示",
    "interrupted": "暂时无法读取记录",
}


async def dispatch(method, arguments, *, parent_id, user_context, call_core):
    return await METHODS[method](
        arguments, parent_id=parent_id, user_context=user_context, call_core=call_core
    )


Rejected = records.Rejected

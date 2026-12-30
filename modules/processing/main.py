"""Processing exports. Source metadata is not part of task browsing."""

from . import processing

PERMISSIONS = processing.PERMISSIONS
Rejected = processing.Rejected

MESSAGES = {
    "permission-denied": "请检查登录状态与读取权限",
    "invalid-input": "查询参数无效",
    "invalid-cursor": "分页游标无效，请刷新后重试",
    "not-found": "找不到对应的任务或原件",
    "method-not-exported": "不支持此操作",
    "input-too-large": "数据过大，无法显示",
    "interrupted": "暂时无法读取数据，请稍后重试",
}


async def dispatch(method, arguments, *, parent_id, user_context, call_core):
    operation, payload = processing.request(method, arguments)
    result = await call_core(
        method=operation, parent_id=parent_id, arguments={"user_context": user_context, **payload}
    )
    return processing.project(method, arguments, result)

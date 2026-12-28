# Eupho 记录

面向日常阅读的只读 WebView 应用原型。按事件开始时间倒序浏览本人记录，长文可展开，支持按日期查看、翻页和刷新。不限定记录类型，不显示结构化数据，不访问来源原件，也没有修改或删除操作。

## 直接体验

```sh
python3 preview/build.py
```

用浏览器打开本地生成的 `dist/Eupho-Records.html`。这是单文件版本，使用 12 条合成记录，不连接服务器。桌面从侧边日历切换日期，手机从顶部选择日期。选择「全部记录」解除日期限制。时间按设备时区显示，跨午夜的记录只列在开始日，查询使用当地连续两个零点组成的半开区间。

## 接入状态

已实现阅读界面、应用查询业务函数和离线预览。**不是可安装的 Tenon 包**。当前 [Core 开发基线](https://github.com/eupho-project/eupho-server/blob/9fad7392b5b5bb466d658329bd74583079ad1466/docs/development/apps.md)支持应用受控读取，页面仍是声明式 JSON；[WebView 讨论 #161](https://github.com/eupho-project/eupho-server/issues/161)不表示已开放正式运行时。暂不适配旧页面，不把用户 HTTP 令牌交给应用。

- [WebView 入口](web/index.html)仅加载同目录资源。部署时只取 `web/`，不要使用预览产物。未注入桥接时不会回退到示例或自行联网。
- 临时的应用内接口是 `window.euphoRecords.browse({start?, end?, cursor?})`，返回 Promise，值为 `{items, next_cursor}`。`start` 和 `end` 同时省略或同时传 UTC ISO 字符串；末页游标为 `null`。拒绝时抛出带稳定 `code` 的错误。宿主适配层须在页面脚本启动前提供该接口，并通过 `onInvalidate(handler)` 在会话或授权失效时通知清屏。它不是拟定的公共 Bridge 标准。
- [业务函数](records.py)仅接受查询范围和游标。待正式接入时，由应用入口校验 Core 来者、绑定和有效调用，为 `browse` 声明 `records.read`，从受信任的本次调用中注入 `parent_id`、`user_context` 和绑定至 `eupho.context` 3.0 的异步 `call_core`。后者按父调用期限执行 `read_records`，将拒绝映射为 `Rejected(code)`。账号由 Core 决定，不从页面接收。只返回 `id/type/content/started_at/ended_at`。
- 仍需完成正式的资源声明和分发、客户端 Bridge 映射、Tenon 服务入口及真机联调。当前未验证线上授权、设备隔离或真实账号的记录。

## 测试

Python 3.11+，业务和预览构建仅用标准库。浏览器测试另需 Node.js、`playwright-core` 和本地 Chromium；测试不启动服务器。

```sh
python3 -B -m unittest discover -s tests -v
python3 preview/build.py
npm install --no-save --no-package-lock playwright-core@1.66.1
CHROMIUM=/path/to/chromium node tests/reader.cjs
```

浏览器测试覆盖桌面与窄屏、分页、切换日期、过期响应、拒绝后清屏、未知类型、纯文本渲染和夏令时。它用测试专用桥接执行 Python 业务函数及模拟 Core 回调；不等于 WebView 或 Tenon 实测。

## 许可证

本项目采用 [Apache License 2.0](LICENSE)（SPDX：`Apache-2.0`）。

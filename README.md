# Eupho 记录

`eupho.records.main` 是一个只读本人记录的 WebView 应用，也是 Eupho 的 WebView 业务示例。按事件开始时间从早到晚阅读，支持类别多选、日历、自动翻页、刷新、展开长文。不限定记录类型，不显示结构化数据，不访问来源原件，也没有修改、删除或外发功能。

适配 `eupho.app` **3.0**、`eupho.context` **3.3** 和 WebView Runtime **1.0**。需要支持 Pipe 1.0 的 Tenon、支持上述服务的 Core 和对应的 `dev0-3` 客户端；旧版声明式页面宿主不能运行此应用。安装目标是 Server，不是浏览器或手机。

**先升级 Core，再更新 Records。** 最低需要 [Core 0.20.0（#179）](https://github.com/eupho-project/eupho-server/pull/179) 提供的 [Context 3.3 记录开始时间分布](https://github.com/eupho-project/eupho-server/blob/ba2eef7ccc580b173d828a141e44458f64294866/docs/protocol/context.md#调用-record_histogram)。目录、分布和正文共用 `records.read`，无需新增权限。

## 先离线体验

```sh
python3 preview/build.py
```

用浏览器打开生成的 `dist/Eupho-Records.html`。它在真实阅读界面内使用 14 条合成记录（含 2 条默认隐藏的基础记录），不连接服务器。应用显示名为「记录」，标题和主导航由宿主提供。顶部可切换「全部」「今天」或选日期，打开、切换日期或更改筛选后定位至当前范围的末屏。向上翻看历史，向下顺着时间读；点击「回到最新」直达当前范围的末屏；末页还在时保留展开状态，否则直接读取最新一页。点击当前范围或底栏的刷新记录按钮可重新查询。单条正文默认显示至多五行，仅在有省略时提示「展开全文」。点击记录可在原位展开全文、类型原名、精确到秒的起止时间和时长；再点一次收起。键盘也可以聚焦行首标记操作。

- 时间尺从当地零点延伸至次日零点。打开时同时查询最新一页和当天完整的分钟分布；「全部」视图遇到其他日期，日历与分布跟随正在阅读的那一天。每根刻度合计 15 分钟内开始的记录，空白时段不压缩。「当日」显示当前筛选下全天的原始条数，折叠、展开和翻页不会改变分布。
- 点击或横向拖动时间尺预览时间，松手后定位到最近有记录的分钟，再上下滚动细读。左右键按有记录的分钟移动。已载入的完整分钟可直接定位，无需下载中间几百条记录。统计失败时不伪造空分布，仍可按时间定位、阅读或刷新。
- 同一分钟内，相邻同类记录按时间间隔排版，间隔不超过 4.5 秒的记录可连续排版，每段最多 4 条。每条单独排版。秒数在正文左侧对齐，极窄窗口和大字号下优先保留正文空间，点开仍可看精确时间。相邻记录的类型、开始时间和结束时间均完全相同时，折成一行并附条数，点开可逐条查看，不对原始记录做合并或删除。
- 时间按设备时区显示，跨午夜的记录只列在开始日；查询窗口是当地连续两个零点组成的半开区间。

点击「类别」，勾选一种或多种记录后点「应用」。未全部勾选时点「全选」勾选列表中的所有类别（含基础记录）；全选后点「清空」取消全部勾选，再点「恢复默认」回到默认视图。关闭弹窗不应用更改。按日期切换、刷新和续页都保留类别，点「清除筛选」保留日期并恢复默认视图。每次打开弹窗都向 Core 查询本人现有记录的类别，与当前日期、已加载的记录无关。类别原样显示服务端返回的类型名，没有预设类别表或逐类型样式。花形标记由名称统一生成，在筛选和正文中一致，可能相似或重复；以类型名为准。离线预览从全部合成记录生成目录。未限制类别时默认隐藏基础记录；限制类别时，只有明确勾选 `base` 才显示它。

每页请求最多 100 条，Core 先筛选再分页；内容较大时可能按 768 KiB 预算提前截页。初次读取按开始时间倒序分页，页面按正序显示。远距离跳转时并行读取目标分钟前后的两页，就绪后一起替换正文；失败时保留原阅读位置。距任一有后续内容的边缘 200 像素以内时自动加载，向上插入时保留阅读位置，向下追加时不跳到新页末尾。首屏未填满或窗口变大时也会自动补页。加载失败暂停续页，点「重试」从原位置继续；切换日期、刷新或更改类别筛选则重新查询。

页面在前台时每分钟通过原有 `browse` 接口检查当前日期与类别范围的第一页。发现不在原首屏和当前阅读窗口中的记录后，底栏显示「有新记录」，不自动刷新或移动阅读位置。点击「查看最新」才重新查询并定位到末屏。检查不跟进游标，不是实时推送，超出第一页的历史补录或旧记录修改需手动刷新查看。

**不要分发预览 HTML 作为应用前端。** [安装清单](package.toml)只交付运行文件，前端逐项列出 [web/](web/) 内三个文件；不含预览、测试和开发环境。单独打开 [Web 入口](web/index.html) 时没有 Bridge，不会加载模拟数据或自行联网。

## 从源码安装

1. 准备 Linux x86_64 或 aarch64、Bash、`/proc`、GNU 常用工具、`flock`、`tar`、gzip 和 Git。以实例运行账号操作已安装兼容 Core 的测试实例，`ROOT` 是**与源码目录互不包含**的实例根绝对路径。在 Records 仓库根检查来源、代码、依赖和实际交付指纹。`vendor/` 会递归交付，勿放入私有文件。

   ```sh
   tenon --root "${ROOT:?}" inspect .
   # 人工核对并设置 FINGERPRINT 为本次完整 sha256-v1:...；不匹配时重新审阅
   tenon --root "$ROOT" install . --approve --expected-fingerprint "${FINGERPRINT:?}"
   ```

2. 可选预热：从**本次已安装的包根**（`$ROOT/packages/eupho.records/` 下对应版本目录）执行。首次缺少 Python 3.14.8 或锁定 SDK 时需要联网；保留同机解释器和专属缓存后可离线启动。不需要预装 uv。

   ```sh
   cache="${ROOT:?}/cache/eupho.records.main"
   mkdir -p -m 700 "$cache"
   env -i TENON_MODULE_CACHE="$cache" ./launch --prewarm
   ```

   [启动器](launch)校验[随包 uv 0.13.6](vendor/README.md) 归档和可执行文件，在模块缓存内加锁、先离线后按锁同步环境。准备命令不占协议标准输入输出，不继承 Pipe 交付套接字；正常启动保留原进程和交付通道，执行 `python -IB main.py`。启动总时限为 300 秒。预热不运行应用。

3. 审核并授予下列 Tenon 服务许可（已有的无需重复），启用模块并按实例流程启动宿主：

   ```sh
   tenon --root "$ROOT" grant eupho.core.main consume eupho.app
   tenon --root "$ROOT" grant eupho.records.main provide eupho.app
   tenon --root "$ROOT" grant eupho.core.main provide eupho.context
   tenon --root "$ROOT" grant eupho.records.main consume eupho.context
   tenon --root "$ROOT" enable eupho.core.main
   tenon --root "$ROOT" enable eupho.records.main
   ```

4. **服务许可不代替用户授权。** 由用户在客户端启用应用并决定是否授予 `records.read`。拒绝授权时不应看到记录。变更授权后由用户手动刷新；切号、关闭或换绑时由宿主废止旧页面与 Bridge。

## 开发：一次读取经过哪里

- [服务入口](main.py)使用[固定版本 Tenon Python SDK](https://github.com/eupho-project/tenon-host/tree/96370915c357f82a95ceff36e7044dec2296bc99/sdk/python)；不监听 HTTP。模块启动时一次性生成确定性 ZIP（路径升序、固定时间和权限、Store，根目录含 `index.html`）。`describe({})` 给出 `frontend.default` 的运行时、字节数和 SHA-256，只导出 `browse`、`histogram` 和 `record_types`，三者均声明 `records.read`。添加静态资源须同步更新清单和[交付测试](tests/test_module.py)。
- `get_frontend({entry, pipe_id})` 只接受 `default`。SDK 核对来自 `eupho.core.main` 的实例、服务、版本和相对 Core 的 `receive` 方向。领取写端后先回复 `{accepted:true}`，再异步写同一份 ZIP 并关闭。由 Core 和客户端校验归档，接手不等于完整交付。
- [阅读界面](web/reader.js)订阅 `window.eupho` 事件并调用 `ready()`，使用 `window.eupho.call('browse', input)`。默认传 `{}`，指定日期加 `start`、`end`（UTC ISO 字符串），翻页加 `cursor`。选择类别时传 `types`（非空类型名数组，例如 `['speech', 'location']`），基础记录与其他类别一样通过 `types` 选择。切换筛选重置游标，不接受页面指定 `limit`。
- 跳转时 `browse` 另传一对参数 `pivot`（目标分钟的 UTC 起点）和 `side`。`before` 取起点严格早于 `pivot` 的记录，倒序向前翻；`after` 含 `pivot`，正序向后翻。保留原先的日期与类别约束，两侧独立使用各自的游标，最后按 ID 去重。午夜前的空区间在应用端直接返回空页。
- `histogram` 接受 `start`、`end` 和可选 `types`，通过 `record_histogram` 查询，固定 `filter.interval_seconds: 60` 和 `time_match: starts_in`。验证边界、间隔、桶数、非负整数和合计后只交付 `{counts,total}`。统计和列表不共享快照，数据变化后可手动刷新。
- 筛选弹窗通过 `window.eupho.call('record_types', {})` 读取类型目录，应用只接受可选的 `cursor`，通过本次授权的 `read_record_types` 返回 `{items, next_cursor}`。每页最多 100 个去重升序的名称，目录游标与正文分开。所有页读完后才展示可选项，读取失败可重试，不用预设类别或正文猜测补齐。关闭弹窗丢弃未提交的选择和迟到结果。
- Core 通过 `call({subject, method, input, user_context})` 交付。只有 `input` 来自页面；[业务函数](records.py)沿用当前绑定、父调用编号和短期 `user_context` 调用 `read_records`，固定 `limit: 100`。默认传 `exclude_type: ['base']`，指定类别时传 `type` 并集。以 `next_cursor` 而非条数判断末页；单条超限时不反复减半请求。
- `browse` 回执为 `{status:200, body:{items,next_cursor,skipped}}`，单条只保留 `id/type/content/started_at/ended_at`。仅非定位查询默认排除基础记录且第一页没有结果时，在同一时间范围额外查询一页 `type: ['base']`，仅用 `skipped` 返回该页份数；还有后续页则加 `at_least: true`，显示「至少」，不把局部计数当总数。其他查询的 `skipped` 为 0。业务拒绝为 `{error:{code,message}}`，不透传内部诊断。
- `permissionchange`、关闭或访问被拒时清空视图、游标和类别目录，丢弃迟到响应，不自动重放。页面不持久化记录。[样式](web/reader.css)优先使用宿主 `--eupho-` 变量，离线预览跟随系统深浅色。日历旁的山水按当前阅读日期在本地绘制，窄屏改为横幅，不读取记录正文，不加载外部图片。强制颜色模式和打印时隐藏插图；减少动态效果模式下关闭过渡和动画。

## 离线测试

业务函数、预览构建仅需 Python 3.11+ 标准库。完整模块测试在 Linux 使用 Python 3.14.8 和锁定 SDK。先在开发环境准备依赖（冷缓存需要联网）：

```sh
uv sync --locked --no-dev --no-install-project
npm install --no-save --no-package-lock playwright-core@1.66.1
```

准备好本地 Chromium 后，以下步骤无需服务器、真实用户或数据库：

```sh
uv lock --check --offline
bash -n launch
.venv/bin/python -B -W error -m unittest discover -s tests -v
python3 -B preview/build.py
CHROMIUM=/path/to/chromium node tests/reader.cjs
```

[模块测试](tests/test_module.py)在子进程中驱动真实 SDK、Unix 交付通道与匿名管道，模拟 Host 和 Core，检查归档、来者、两个合成用户的乱序回调、换绑和错误脱敏。[浏览器测试](tests/reader.cjs)检查桌面与窄屏、正序与跨日补页定位、新记录提示、完整分布、拖动与键盘跳转、双向独立续页、触屏与重复小时、未知类型与跨页折叠、100+1 条续页、类别目录分页与失败重试、类别多选、日期、夏令时、长文、纯文本、撤权和迟到响应。这些不代替真实 Core 授权与客户端隔离验收。联调时使用独立实例及两个合成账号，逐一核对未授权、各自的日期与分页、在途撤权、切号后无旧记录以及两端归档摘要一致。

## 许可证

本项目采用 [Apache License 2.0](LICENSE)。启动器改自 [Eupho Package Template db409b1](https://github.com/eupho-project/eupho-package-template/tree/db409b1af1ca0f43c61317741db582f3a5c0a7dc)；uv 的来源和许可证见[随包说明](vendor/README.md)。

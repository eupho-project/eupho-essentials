# Eupho 记录

`eupho.records.main` 是一个只读本人记录的 WebView 应用，也是 Eupho 的 WebView 业务示例。按事件开始时间倒序阅读，支持日历、自动翻页、刷新、展开长文。不限定记录类型，不显示结构化数据，不访问来源原件，也没有修改、删除或外发功能。

适配 `eupho.app` **3.0**、`eupho.context` **3.0** 和 WebView Runtime **1.0**。需要支持 Pipe 1.0 的 Tenon、支持上述服务的 Core 和对应的 `dev0-3` 客户端；旧版声明式页面宿主不能运行此应用。安装目标是 Server，不是浏览器或手机。

## 先离线体验

```sh
python3 preview/build.py
```

用浏览器打开生成的 `dist/Eupho-Records.html`。它在真实阅读界面内使用 14 条合成记录（含 2 条默认隐藏的基础记录），不连接服务器。应用显示名为「记录」，标题和主导航由宿主提供。顶部可切换「全部」「今天」或选日期，点击当前范围或列表末尾的「重新加载记录」可刷新。桌面按时间、类型和正文三列排列，窄屏将正文置于下一行。日期分组滚动吸顶，超过两行的正文可点击展开。时间按设备时区显示，跨午夜的记录只列在开始日；查询窗口是当地连续两个零点组成的半开区间。

列表距底部 200 像素以内时自动加载更早的记录。首屏未填满或窗口变大时也会自动补页。加载失败暂停续页，点「重试」从原位置继续；切换日期、刷新或更改基础记录开关则重新查询。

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

- [服务入口](main.py)使用[固定版本 Tenon Python SDK](https://github.com/eupho-project/tenon-host/tree/96370915c357f82a95ceff36e7044dec2296bc99/sdk/python)；不监听 HTTP。模块启动时一次性生成确定性 ZIP（路径升序、固定时间和权限、Store，根目录含 `index.html`）。`describe({})` 给出 `frontend.default` 的运行时、字节数和 SHA-256，只导出需要 `records.read` 的 `browse`。添加静态资源须同步更新清单和[交付测试](tests/test_module.py)。
- `get_frontend({entry, pipe_id})` 只接受 `default`。SDK 核对来自 `eupho.core.main` 的实例、服务、版本和相对 Core 的 `receive` 方向。领取写端后先回复 `{accepted:true}`，再异步写同一份 ZIP 并关闭。由 Core 和客户端校验归档，接手不等于完整交付。
- [阅读界面](web/reader.js)订阅 `window.eupho` 事件并调用 `ready()`。先 `await window.eupho.call('browse', {})`，指定日期时改传 `{start, end}`（UTC ISO 字符串），翻页时在原参数上加 `cursor`，不传 `limit`。Promise 直接得到 `{items, next_cursor, skipped}`，末页游标为 `null`。**默认不返回基础记录**（`type` 为 `base`，每份上传一条），`skipped` 是这次调用略过的条数；顶部的「显示基础记录」会在参数里加 `base: true`。只有基础记录时页面显示已上传的份数，不显示成空白。`permissionchange`、关闭或访问被拒时清空视图和游标，丢弃迟到响应，不自动重放。页面不保存记录。[样式](web/reader.css)优先使用宿主 `--eupho-` 变量；类型标签按宿主 `color-scheme` 配色，旧内核不支持 `light-dark()` 时退回正文色。时间、星期和工具栏字号随正文字号缩放。离线预览跟随系统深浅色。
- Core 通过 `call({subject, method, input, user_context})` 交付。只有 `input` 来自页面；[业务函数](records.py)拒绝账号、上下文、页大小等额外参数。通过本次绑定调用 `read_records`，SDK 参数 `parent` 为原 `tenon.invoke` 请求编号，线上字段为 `parent_id`。每次回调只使用外层短期 `user_context`，不改投其他绑定。仅在明确的 `input-too-large` 拒绝时缩小同一查询的页大小。Core 的查询只能按类型包含、不能排除，所以基础记录在业务函数里丢弃；一页全是基础记录时接着读下一页，每次调用最多读 5 页，仍没有可显示的记录就返回空 `items` 和游标，页面在接近底部时自动继续。没有新增可见记录时，两次查询之间至少间隔 500 毫秒。成功回执为 `{status:200, body:{items,next_cursor,skipped}}`，单条只保留 `id/type/content/started_at/ended_at`；业务拒绝为 `{error:{code,message}}`，不透传内部诊断。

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

[模块测试](tests/test_module.py)在子进程中驱动真实 SDK、Unix 交付通道与匿名管道，模拟 Host 和 Core，检查归档、来者、两个合成用户的乱序回调、换绑和错误脱敏。[浏览器测试](tests/reader.cjs)检查桌面与窄屏、分页、日期、夏令时、长文、纯文本、撤权和迟到响应。这些不代替真实 Core 授权与客户端隔离验收。联调时使用独立实例及两个合成账号，逐一核对未授权、各自的日期与分页、在途撤权、切号后无旧记录以及两端归档摘要一致。

## 许可证

本项目采用 [Apache License 2.0](LICENSE)。启动器改自 [Eupho Package Template db409b1](https://github.com/eupho-project/eupho-package-template/tree/db409b1af1ca0f43c61317741db582f3a5c0a7dc)；uv 的来源和许可证见[随包说明](vendor/README.md)。

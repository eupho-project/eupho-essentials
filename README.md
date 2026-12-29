# Eupho Processing · 处理任务

在 Eupho 中浏览**自己的处理任务**。默认按最近更新时间倒序，支持按创建时间排序，按处理器或状态筛选。点开任务可看失败原因、打回说明、部分成功的缺口，以及同一原件的其他处理批次。

**只读。** 不发派或重试任务，不改授权和设置，不读取原始文件或记录正文，不外发或持久化用户数据。处理成功但没有生成记录与部分成功、打回、失败分别展示。生成条数指当时的结果，不是当前仍存在的记录数。

## 离线预览

在仓库根用 Python 3.11+ 执行：

```sh
python3 -B preview/build.py
```

用浏览器打开 `dist/Eupho-Processing.html`。这是同一套页面配合 16 个合成任务，不需要安装 Tenon 或连接服务器。点「异常」→「部分成功」→「查看原件信息」可看相对缺口；再点「同一原件的处理历史」查看另一处理器的结果。预览每页 10 条，便于体验翻页。

预览不参与交付。直接打开[正式入口](web/index.html)没有宿主 Bridge 时只提示从 Eupho 打开，绝不切换到模拟数据。

## 使用和权限

| 功能 | 应用方法 | Core 回调 | 本人授权 |
|---|---|---|---|
| 任务列表、原件处理历史 | `tasks` | `read_processing` | `processing.read` |
| 批次详情 | `detail` | `get_processing` | `processing.read` |
| 在线处理器及输入授权情况 | `processors` | `read_processors` | `processing.read` |
| 点击「查看原件信息」 | `source` | `get_raw_data` | `raw_data.read_metadata` |

- 只授予 `processing.read` 即可使用前三项。列表不逐行查询原件；只有主动查看时才读文件名、类型、采集时间、大小等元数据。没有该权限不影响查看任务。缺口按距原件起点的分:秒展示，取得有效时长后标出可定位区间。未标出的范围不保证全部成功。
- 「异常」包括部分成功、失败和已打回；已取消单列。日期按设备时区和当前排序字段分组，不代表采集日期。处理器目录只显示在线项；历史中的其他处理器按模块 ID 展示，不推断是否已卸载。
- 任务每页最多 40 条，目录每页最多 100 项，依据游标续读。分页不是快照，按批次 ID 去重。停留在首屏且有在途任务时每 20 秒刷新列表；打开详情、离开页面、翻页、读取出错或焦点停在任务行时暂停。手动刷新重新读取目录和第一页。
- 宿主通知权限变化、即将关闭或页面离开时清除视图，丢弃迟到结果。权限变化后需手动刷新。切换账号、换绑和销毁时由客户端废止旧 Bridge。

## 安装到测试实例

需要支持 WebView Runtime 1.0 的客户端、Linux x86_64 或 aarch64 的 Tenon 和含 [Core #177](https://github.com/eupho-project/eupho-server/pull/177) 的服务端（Core 0.18.0，`eupho.app` 3.0、`eupho.context` 3.1）。旧 Context 3.0 不能提供任务查询。客户端也需要能展示并授予这两种读取权限。

以下命令在源码根执行，使用已初始化、停机且已安装兼容 Core 的测试根，`ROOT` 是与源码目录互不包含的绝对路径。安装前审阅[清单](package.toml)、[启动器](launch)、锁定依赖和交付指纹。首次启动可能需要网络准备 Python 3.14.8 和 SDK。

```sh
tenon --root "${ROOT:?}" inspect .
# 核对全部交付内容后，手动设置 FINGERPRINT 为本次完整 sha256-v1:…
tenon --root "$ROOT" install . --yes --expected-fingerprint "${FINGERPRINT:?}"
# 只补充缺失的服务许可，已启用或已有许可的步骤可跳过
tenon --root "$ROOT" grant eupho.core.main consume eupho.app
tenon --root "$ROOT" grant eupho.processing.main provide eupho.app
tenon --root "$ROOT" grant eupho.core.main provide eupho.context
tenon --root "$ROOT" grant eupho.processing.main consume eupho.context
tenon --root "$ROOT" enable eupho.core.main
tenon --root "$ROOT" enable eupho.processing.main
tenon --root "$ROOT" run
```

Tenon 服务许可不代替用户授权。用户在客户端启用「处理任务」，选择需要的读取权限。模块不监听 HTTP；[前端](web/app.js)只通过 `window.eupho` 调用当前 App，[入口](main.py)验证绑定并在此次调用内使用临时上下文，[查询层](processing.py)限制参数和返回字段。前端 ZIP 只含 `index.html`、`app.css`、`app.js`。

## 开发验证

对照 [Context 契约](https://github.com/eupho-project/eupho-server/blob/a1e748f473a5492f94a1ed46b00254a8b19fa029/docs/protocol/context.md)、[任务语义](https://github.com/eupho-project/eupho-server/blob/a1e748f473a5492f94a1ed46b00254a8b19fa029/docs/api/tasks.md) 和 [WebView Bridge 候选契约](https://github.com/eupho-project/eupho-server/blob/a1e748f473a5492f94a1ed46b00254a8b19fa029/docs/proposals/webview.md#w5-javascript-bridge)。日常改动从最新 `dev` 分支开发，向 `dev` 提 PR。只用合成数据验证。

```sh
uv sync --locked --no-dev --no-install-project
uv lock --check --offline
bash -n launch
.venv/bin/python -B -W error -m unittest discover -s tests -v
python3 -B preview/build.py
npm install --ignore-scripts --no-save --no-package-lock playwright-core@1.66.1
CHROMIUM=/path/to/chromium node tests/browser.cjs
```

[浏览器测试](tests/browser.cjs)覆盖真实入口与模拟 Bridge、宽窄屏、深色大字、按需授权、翻页恢复和撤权清屏。Python 测试通过 SDK 子进程、匿名管道和合成宿主验证并发、版本、归档及投影。

[隔离联调](tests/live.py)额外需要已审阅的 [Core 源码](https://github.com/eupho-project/eupho-server/tree/a1e748f473a5492f94a1ed46b00254a8b19fa029) 和 [Tenon/SDK](https://github.com/eupho-project/tenon-host/tree/b2a6767ccabf648ef1b9d20d6e86dabde135858a)。按 [Core 测试说明](https://github.com/eupho-project/eupho-server/blob/a1e748f473a5492f94a1ed46b00254a8b19fa029/docs/modules/testing.md)准备含开发依赖的 Core 环境及 `tenon` 可执行文件。在本仓根由非 root 用户执行：

```sh
"${CORE:?}/.venv/bin/python" -B tests/live.py --core "$CORE" --tenon "${TENON:?}"
```

脚本会实际安装和启动这三份受信源码（Core、合成处理器、本 App），使用临时运行根、私有 PostgreSQL、回环 HTTP、两名合成用户，验证前端 ZIP、权限拆分、部分成功详情、40+1 条分页、账号隔离和撤权。不访问已有实例，不替代 Desktop / Phone 真机验收。

## 来源

基于 [Eupho Records 4c3cc8c](https://github.com/eupho-project/eupho-records/tree/4c3cc8ca198ce512104fab008eb3a5fb6b55b2d3) 的模块和启动结构改编，沿用 [Apache-2.0](LICENSE)。启动器原型来自 [Eupho Package Template](https://github.com/eupho-project/eupho-package-template/tree/db409b1af1ca0f43c61317741db582f3a5c0a7dc)。随包 uv 来源及第三方许可证见 [vendor 说明](vendor/README.md)。

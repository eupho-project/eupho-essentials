# Eupho Essentials · 基础应用

一次安装，两个独立的只读 WebView 应用。**记录**用来读个人记录，**处理任务**用来检查数据处理情况。可只启用其中一个，也可以同时使用。两者都不派单、不修改记录、不读取原始文件内容、不外发数据。

| 应用 | 完整模块 ID | 最低 `eupho.context` | 个人授权 |
| --- | --- | --- | --- |
| [记录](modules/records/README.md) | `eupho.essentials.records` | 3.3 | `records.read` |
| [处理任务](modules/processing/README.md) | `eupho.essentials.processing` | 3.1 | `processing.read`；按需另授 `raw_data.read_metadata` |

[软件包](package.toml) `eupho.essentials` 是安装、升级和卸载单元。两个模块均提供 `eupho.app` 3.0，各自运行在单独的进程中，有各自的服务许可、用户授权、缓存和前端 ZIP。两个入口都需要支持 WebView Runtime 1.0 和 HTTP `dev0-3` 的客户端。建议使用 [Core 0.20.0](https://github.com/eupho-project/eupho-server/tree/ba2eef7ccc580b173d828a141e44458f64294866) 或兼容版本运行整包。

## 离线预览

无需登录、服务器或打包工具。用 Python 3.11+ 在仓库根执行：

```sh
python3 -B preview/build.py
```

打开 `dist/Eupho-Records.html` 或 `dist/Eupho-Processing.html`。两个文件分别给实际界面注入合成数据，能直接在浏览器里试用。**不要将预览当作正式入口。** 正式模块只交付各自的 HTML、CSS 和 JS，无宿主时不会载入演示数据或自行联网。

## 从独立包迁移

这不是对旧包执行 `upgrade`。新包改变了模块身份，**原有授权不会自动转移**。

| 原包 / 原模块 | 新模块 |
| --- | --- |
| `eupho.records` / `eupho.records.main` | `eupho.essentials.records` |
| `eupho.processing` / `eupho.processing.main` | `eupho.essentials.processing` |

1. 记下旧版提交、启用状态和许可。在测试实例先核对新包，保留旧包作为回退选项。记录、原件和处理历史仍由 Core 持有，不需要导出、重建或重算。
2. 按下节安装新包。切换时停用相应的旧模块，避免目录里出现两个同名入口。不要撤销其他 App 仍依赖的 Core 侧服务许可。
3. 只启用所需的新模块。更新部署脚本、自动化及收藏中的模块 ID，按账号分别确认新应用和权限。退出旧页面，从目录重新打开；不要复用旧的应用修订、上下文或客户端分区。
4. 验证浏览、筛选和权限后，再决定是否撤销旧授权、卸载旧包。归档 GitHub 仓库不会改变现有部署。回退时停用对应的新模块，恢复旧模块及其必要许可，核对账号授权后重开。**卸载 Essentials 会同时移除两个模块**，只想关闭一个时用 `disable`。

## 安装到已有的测试实例

在 Linux x86_64 或 aarch64 使用兼容的 [Tenon](https://github.com/eupho-project/tenon-host/blob/c50420568430a77ce798113a0893a6cf4bf39757/docs/reference/cli.md)、Bash、Git、`/proc`、GNU 常用工具、`flock`、`tar` 和 gzip。使用实例运行账号；`ROOT` 为已初始化、停机、已安装 Core 且与源码互不包含的运行根绝对路径。在本仓库根操作。先核对源码、[交付白名单](package.toml)、[启动器](launch)、随包资源和本次完整指纹。

```sh
tenon --root "${ROOT:?}" inspect .
# 审核后手动设置 FINGERPRINT 为本次完整 sha256-v1:…
tenon --root "$ROOT" install . --yes --expected-fingerprint "${FINGERPRINT:?}"
```

首次运行可能联网准备 Python 3.14.8 和已锁定的 SDK。可在**本次安装后的包目录**中预热。两个缓存独立，即使同包也不要共用虚拟环境。以记录为例，处理任务将 `app` 改为 `processing`：

```sh
app=records
cache="${ROOT:?}/cache/eupho.essentials.$app"
mkdir -p -m 700 "$cache"
env -i TENON_MODULE_CACHE="$cache" ./launch "$app" --prewarm
```

仅补充缺失的服务许可，已启用的模块跳过 `enable`。只要一个应用时，将循环中的列表改成所需的一项。

```sh
tenon --root "$ROOT" grant eupho.core.main consume eupho.app
tenon --root "$ROOT" grant eupho.core.main provide eupho.context
tenon --root "$ROOT" enable eupho.core.main
for app in records processing; do
    id="eupho.essentials.$app"
    tenon --root "$ROOT" grant "$id" provide eupho.app
    tenon --root "$ROOT" grant "$id" consume eupho.context
    tenon --root "$ROOT" enable "$id"
done
tenon --root "$ROOT" run
```

检查 `status` 和客户端在线目录。Tenon `Ready` 不等于 Core 已准入，服务许可不等于个人授权。每个账号在客户端分别启用和授权两个应用。只看任务不必允许读取原件元数据。

## 维护与验证

- [入口](main.py)只接受来自清单的固定子命令。每个进程只导入对应的业务模块。[共享运行层](shared/runtime.py)按模块路径打包，通过 Pipe 交付前端；用户上下文、绑定、父调用编号和截止时间仅属于本次调用。页面不接触 Bearer，也不直连 Core。
- 两个应用不共享业务状态，不互相调用。权限变化、关闭和离开时清屏并丢弃迟到响应。账号切换、换绑和销毁时还需要客户端废止旧 Bridge。参考 [App 协议](https://github.com/eupho-project/eupho-server/blob/ba2eef7ccc580b173d828a141e44458f64294866/docs/protocol/app.md)、[Context 3.3](https://github.com/eupho-project/eupho-server/blob/ba2eef7ccc580b173d828a141e44458f64294866/docs/protocol/context.md) 和 [WebView 候选契约](https://github.com/eupho-project/eupho-server/blob/ba2eef7ccc580b173d828a141e44458f64294866/docs/proposals/webview.md)。
- 从最新 `dev` 创建工作分支并向 `dev` 提 PR。使用合成数据；改共享层时同时验证两个应用。新增前端资源时更新交付白名单和 ZIP 断言。预览、文档、测试不进入安装包。

在仓库根执行，Chromium 需另行准备：

```sh
uv sync --locked --no-dev --no-install-project
uv lock --check --offline
bash -n launch
.venv/bin/python -B -W error -m unittest discover -s tests -v
python3 -B preview/build.py
npm install --ignore-scripts --no-save --no-package-lock playwright-core@1.66.1
export CHROMIUM=/absolute/path/to/chromium
node tests/reader.cjs
node tests/browser.cjs
```

[双模块联调](tests/live.py)需要已审阅的 Core `ba2eef7` 及其开发依赖、Tenon `c504205` 可执行文件。本项目和 Core 锁定同一 [Python SDK](https://github.com/eupho-project/tenon-host/tree/b2a6767ccabf648ef1b9d20d6e86dabde135858a/sdk/python)。按 [Core 测试说明](https://github.com/eupho-project/eupho-server/blob/ba2eef7ccc580b173d828a141e44458f64294866/docs/modules/testing.md)准备环境；用非 root 用户，设置 `CORE` 为 Core 检出根，`TENON` 为宿主程序绝对路径。脚本会**实际安装和执行**两份源码包和 Core 自带的合成处理器，使用临时 Tenon 根、私有 PostgreSQL、回环 HTTP 及两名合成用户，不接受外部实例地址。

```sh
"${CORE:?}/.venv/bin/python" -B tests/live.py --core "$CORE" --tenon "${TENON:?}"
```

验证两份 ZIP、模块独立启停与撤权、账号隔离、记录目录与时间分布、处理缺口和任务分页。浏览器模拟和宿主联调不替代 Desktop / Phone 真机验收。

## 来源与许可

首次合并保留 [Records `c7434b7`](https://github.com/eupho-project/eupho-records/tree/c7434b798604b1c18bad5f70d542d2e6da0a03d2) 与 [Processing `0edee84`](https://github.com/eupho-project/eupho-processing/tree/0edee84fef71d43a2a0311b7b90d5af2074fd068) 两条 Git 历史。两者原有业务实现和页面分开保留；启动、协议交付、测试和预览适配同包双模块。沿用 [Apache-2.0](LICENSE)。启动器源自 [Eupho Package Template](https://github.com/eupho-project/eupho-package-template/tree/db409b1af1ca0f43c61317741db582f3a5c0a7dc)，随包 uv 的来源和许可见 [vendor](vendor/README.md)。

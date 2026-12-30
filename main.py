"""Start exactly the module selected by the Tenon manifest, never by a WebView."""

import asyncio
import sys
from pathlib import Path

from tenon_sdk import RpcError


def main():
    # The isolated interpreter (-I) does not import from the working directory.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from shared.runtime import serve

    match sys.argv[1:]:
        case ["records"]:
            from modules.records import main as app
        case ["processing"]:
            from modules.processing import main as app
        case _:
            raise SystemExit("请选择 records 或 processing 模块。")
    asyncio.run(serve(sys.argv[1], app))


if __name__ == "__main__":
    try:
        main()
    except OSError, EOFError, ValueError, TypeError, KeyError, RpcError, RecursionError:
        sys.exit("应用启动或通信失败，请检查版本、绑定和服务许可。")

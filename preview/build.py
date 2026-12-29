"""Build the standalone demo; never package its synthetic bridge for Tenon."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"


def build():
    html = (WEB / "index.html").read_text("utf-8")
    css = (WEB / "app.css").read_text("utf-8")
    js = (WEB / "app.js").read_text("utf-8")
    mock = (ROOT / "preview" / "bridge.js").read_text("utf-8")
    html = html.replace('<link rel="stylesheet" href="./app.css">', f"<style>{css}</style>")
    html = html.replace(
        '<script src="./app.js"></script>', f"<script>{mock}</script><script>{js}</script>"
    )
    if "./app." in html or js not in html or css not in html:
        raise ValueError("Check preview entry points")
    target = ROOT / "dist" / "Eupho-Processing.html"
    target.parent.mkdir(exist_ok=True)
    target.write_text(html, encoding="utf-8")
    print(target)


if __name__ == "__main__":
    build()

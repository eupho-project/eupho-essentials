"""Generate two standalone synthetic demos. No mock code goes into either App ZIP."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def build(module, asset, bridge):
    web = ROOT / "modules" / module / "web"
    html = (web / "index.html").read_text("utf-8")
    css = (web / f"{asset}.css").read_text("utf-8")
    js = (web / f"{asset}.js").read_text("utf-8")
    mock = (ROOT / "preview" / bridge).read_text("utf-8")
    if module == "records":
        html = html.replace(
            "script-src 'self'; style-src 'self'",
            "script-src 'unsafe-inline'; style-src 'unsafe-inline'",
        )
        html = html.replace("</nav>", '<span id="demo">示例数据</span></nav>')
        for name in ("markdown-it.min.js", "katex.min.js", "katex.min.css", "message.js"):
            kind, tag = "script", f'<script src="{name}"></script>'
            if name.endswith(".css"):
                kind, tag = "style", f'<link rel="stylesheet" href="{name}">'
            source = (web / name).read_text("utf-8")
            if tag not in html or f"</{kind}" in source.lower():
                raise ValueError(f"Cannot inline {name}")
            html = html.replace(tag, f"<{kind}>{source}</{kind}>")
    for prefix in ("", "./"):
        html = html.replace(
            f'<link rel="stylesheet" href="{prefix}{asset}.css">', f"<style>{css}</style>"
        )
        html = html.replace(
            f'<script src="{prefix}{asset}.js"></script>',
            f"<script>{mock}</script><script>{js}</script>",
        )
    if js not in html or css not in html or mock not in html:
        raise ValueError(f"Check {module} preview entry points")
    target = ROOT / "dist" / f"Eupho-{module.title()}.html"
    target.parent.mkdir(exist_ok=True)
    target.write_text(html, encoding="utf-8")
    print(target)


if __name__ == "__main__":
    build("records", "reader", "sample.js")
    build("processing", "app", "bridge.js")

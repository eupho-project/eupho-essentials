"""Package the real view and the offline sample provider into one portable HTML."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / 'web'


def build():
    html = (WEB / 'index.html').read_text(encoding='utf-8')
    css = (WEB / 'reader.css').read_text(encoding='utf-8')
    js = (WEB / 'reader.js').read_text(encoding='utf-8')
    mock = (ROOT / 'preview/sample.js').read_text(encoding='utf-8')
    html = html.replace("script-src 'self'; style-src 'self'",
                        "script-src 'unsafe-inline'; style-src 'unsafe-inline'")
    html = html.replace('<link rel="stylesheet" href="reader.css">', f'<style>{css}</style>')
    html = html.replace('</nav>', '<span id="demo">示例数据</span></nav>')
    html = html.replace('<script src="reader.js"></script>', f'<script>{mock}</script><script>{js}</script>')
    target = ROOT / 'dist/Eupho-Records.html'
    target.parent.mkdir(exist_ok=True)
    target.write_text(html, encoding='utf-8')


if __name__ == '__main__':
    build()

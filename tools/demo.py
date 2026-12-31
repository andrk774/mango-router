"""Produce an all-local, network-disabled HTML demo."""

import base64
from pathlib import Path
import re

root = Path(__file__).resolve().parents[1]
web = root / "web"


def data(file, mime):
    return f"data:{mime};base64," + base64.b64encode((web / file).read_bytes()).decode()


html = (
    (web / "index.html")
    .read_text()
    .replace("connect-src 'self'", "connect-src 'none'")
    .replace("script-src 'self'", "script-src 'unsafe-inline'")
    .replace("font-src 'self'", "font-src data:")
)
css = (web / "style.css").read_text()
for font in ["latin.woff2", "cyrillic.woff2"]:
    css = css.replace(font, data(font, "font/woff2"))
html = re.sub(r'<link rel="manifest".*?>', "", html)
html = html.replace(
    '<link rel="stylesheet" href="style.css" />', f"<style>{css}</style>"
)
html = html.replace(
    '<link rel="stylesheet" href="planner.css" />',
    "<style>" + (web / "planner.css").read_text() + "</style>",
)
html = re.sub(
    r'<script src="([a-z-]+\.js)"></script>',
    lambda match: "<script>\n" + (web / match[1]).read_text() + "\n</script>",
    html,
)
html = html.replace("<body>", "<body><script>window.MANGO_DEMO=true;</script>")
html = html.replace('="icon.svg"', '="' + data("icon.svg", "image/svg+xml") + '"')
assert (
    '<link rel="stylesheet"' not in html
    and "<script src=" not in html
    and "connect-src 'none'" in html
)
html += (
    "\n<!--\n"
    + "\n".join(
        file.read_text() for file in sorted((root / "licenses").glob("*.txt"))
    ).replace("--", "—")
    + "\n-->\n"
)
(root / "out").mkdir(exist_ok=True)
(root / "out/Mango-Router-Demo.html").write_text(html)

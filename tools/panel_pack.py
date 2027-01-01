"""Deterministic indentation-only packing for the smaller AX3600 filesystem."""
from pathlib import Path
import re
import sys


def packed(path):
    raw = path.read_bytes()
    if path.suffix != ".js":
        return raw
    # Keep line endings, comments, template content and explicit continuations.
    output = []
    template = continuation = False
    for line in raw.splitlines(keepends=True):
        output.append(line if template or continuation else line.lstrip(b" \t"))
        if len(re.findall(rb"(?<!\\)`", line)) % 2:
            template = not template
        continuation = line.rstrip(b"\r\n").endswith(b"\\")
    return b"".join(output)


if __name__ == "__main__":
    for src in (Path(__file__).resolve().parents[1]/"web").iterdir():
        if src.is_file():
            (Path(sys.argv[1]) / src.name).write_bytes(packed(src))

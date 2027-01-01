"""Rotate bench JSONL received on the observer's stdin, never on flash."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sys


def rotate(source, directory):
    """Create a fresh run directory. Each original record belongs to one UTC day."""
    directory.mkdir(mode=0o700)
    file = previous = opened = None
    try:
        while line := source.readline(65537):
            if len(line) > 65536 or not line.endswith(b"\n"):
                raise ValueError("Незавершённая или слишком длинная строка")
            t = json.loads(line)["time"]
            if type(t) is not int or t < 0 or (previous is not None and t <= previous):
                raise ValueError("Нарушена последовательность замеров")
            day = datetime.fromtimestamp(t, timezone.utc).date()
            if opened != day:
                if file:
                    file.close()
                file = (directory / f"{day}.jsonl").open("xb")
                opened = day
            file.write(line)
            file.flush()
            previous = t
    finally:
        if file:
            file.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    rotate(sys.stdin.buffer, parser.parse_args().directory)

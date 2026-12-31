"""Synthetic manifest changes only. No flashing, builds or connections."""
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"tools"))
from profiles import compare, saving
with TemporaryDirectory() as folder:
    a,b=[Path(folder)/part for part in ["a","b"]]
    common="kernel - 6.12\nipq-wifi-xiaomi_ax3600 - 1\n"
    a.write_text(common+"kmod-ath11k - old\nnlbwmon - 2\n")
    b.write_text(common+"kmod-ath11k - new\n")
    assert "old → new" in compare(a,b)[0]
    assert "DFS" in " ".join(compare(a,b))
    assert saving(a,b)==len("nlbwmon - 2\n")
    b.write_text("kernel - 5.99\n")
    try: compare(a,b)
    except ValueError: pass
    else: raise AssertionError("Wrong board")
print("PASS manifest comparison, radio checklist, profile guard and size delta")

"""Run the local OpenWrt network fixtures inside an ARM64 VM without a NIC."""
import argparse
from pathlib import Path
import tempfile
import arm64_lab as base


def prepare(fs,env):
    previous=(fs/"load").read_text().split("MANGO_GUEST=disposable")[0]
    (fs/"scenario").write_text(previous+Path(__file__).with_suffix(".sh").read_text())
    (fs/"scenario").chmod(0o755)


def verify(output):
    for marker in ("PASS IPP owner", "PASS IPP guest", "PASS multicast owner", "PASS multicast visitors",
                   "PASS conntrack", "PASS TCP quiet", "PASS TCP busy","PASS TCP reordered","EOT"):
        if marker not in output:
            raise ValueError(marker)
    if "FAIL" in output:raise ValueError("guest run failed")


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("image",type=Path)
    p.add_argument("--cache",type=Path,default=base.ROOT/"out/virt")
    p.set_defaults(load=True,vpn=False,config=None,bursts=False)
    args=p.parse_args()
    base.download(args.cache)
    with tempfile.TemporaryDirectory() as tmp:
        base.lab(args,Path(tmp),prepare=prepare,verify=verify)

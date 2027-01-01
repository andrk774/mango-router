"""Observe a routed client and an independent direct client in an isolated Linux guest."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import tempfile
import time

import arm64_lab as base


def prepare(fs, env):
    shutil.copyfile(Path(__file__).with_suffix(".sh"),fs/"scenario")
    (fs/"scenario").chmod(0o755)
    (fs/"reference").write_text(str(int(time.time())))


def verify(output):
    lines=output.splitlines()
    start=lines.index("BEGIN network")
    clocks=[s for s in lines[:start] if s.startswith("CLOCK ")]
    if len(clocks)!=2 or abs(int(clocks[-1].split("=")[-1]))<=60:
        raise ValueError("Missing clock samples before network changes")
    rows=[s.split()[1:] for s in lines if s.startswith("PROBE ")]
    if [a+b for _,_,a,b in rows]!=["11","01","01","11","00"]:
        raise ValueError(f"Unexpected control or routed results {rows}")
    if lines[lines.index("STOP unresolved")+1]!="EOT":
        raise ValueError("Missing observer stop")
    times=[float(value) for row in rows for value in row[:2]]
    if times!=sorted(times):
        raise ValueError("Non-monotone guest timestamps")
    def when(label):
        return float(re.search("^"+label+r" ([0-9.]+)$", output,re.M)[1])
    print(json.dumps(dict(clocks=clocks,probes=rows,routedFailures=2,
        firstMissToRecoverySeconds=round(float(rows[3][0])-float(rows[1][0]),3),
        postRecoveryWaitSeconds=round(when("PRIMARY_READY")-when("RECOVERY"),3),
        diagnosisAfterTargetLoss="unknown"),indent=2))
    print("PASS clock before changes, independent control path, recovery window and stop on target loss")


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("image",type=Path)
    p.add_argument("--cache",type=Path,default=base.ROOT/"out/virt")
    p.set_defaults(load=False,vpn=False,config=None,bursts=False)
    args=p.parse_args()
    for path in (args.image,Path(__file__).with_suffix(".sh")):
        print(path.name,hashlib.sha256(path.read_bytes()).hexdigest())
    base.download(args.cache)
    with tempfile.TemporaryDirectory() as tmp:
        base.lab(args,Path(tmp),prepare=prepare,verify=verify)

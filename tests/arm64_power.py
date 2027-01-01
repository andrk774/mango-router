"""Hard-stop QEMU at a UCI boundary. The sole drive is an empty private temporary file."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import select
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time

import arm64_lab as base

sys.path.insert(0,str(base.ROOT / "tools"))
from observer import power_cycles


def cycle(work, kernel, number):
    cmd = [
        "qemu-system-aarch64","-M","virt","-cpu","cortex-a53","-m","256",
        "-nographic","-nodefaults","-serial","stdio","-nic","none","-no-reboot",
        "-kernel",kernel,"-initrd","initrd","-append",
        f"console=ttyAMA0 panic=1 quiet mango_round={number}",
        "-drive","file=state.raw,format=raw,if=none,id=testdisk,cache=writeback",
        "-device","virtio-blk-device,drive=testdisk",
    ]
    with subprocess.Popen(cmd,cwd=work,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,
                          stdin=subprocess.DEVNULL) as guest:
        try:
            deadline=time.monotonic()+90
            data=b""
            while len(data)<131072:
                remaining=deadline-time.monotonic()
                if remaining<=0 or not select.select([guest.stdout],[],[],remaining)[0]:
                    break
                chunk=os.read(guest.stdout.fileno(),4096)
                if not chunk:
                    break
                data+=chunk
                if re.search(rb"^CUT [0-9a-f-]{36} [0-9a-f]{64}\r?\n",data,re.M):
                    break
        finally:
            if guest.poll() is None:
                guest.kill()
            guest.wait()
    log=data.decode(errors="replace").replace("\r","")
    records=re.findall(r"^(READ|CUT) ([0-9a-f-]{36}) ([0-9a-f]{64})$",log,re.M)
    if [r[0] for r in records]!=(["READ","CUT"] if number else ["CUT"]) or len({r[1] for r in records})!=1:
        raise RuntimeError("Не подтверждён виртуальный цикл\n"+log[-1400:])
    return records


def run(args,work):
    ib=Path(os.environ["IB_DIR"]).resolve()/"staging_dir/host/bin"
    kernel=args.cache.resolve()/base.KERNEL
    if hashlib.sha256(kernel.read_bytes()).hexdigest()!=base.DIGESTS[base.KERNEL]:
        raise ValueError("Неверная версия ядра")
    with tarfile.open(args.image) as archive:
        (work/"root.sq").write_bytes(archive.extractfile("sysupgrade-xiaomi_ax3600/root").read())
    subprocess.run([ib/"unsquashfs4","-no-progress","-d","fs","root.sq",
                    "etc","bin","lib","sbin","usr"],cwd=work,check=True,stdout=subprocess.DEVNULL)
    fs=work/"fs"
    for folder in ("proc","sys","dev","tmp","mnt","run"):
        (fs/folder).mkdir(exist_ok=True)
    (fs/"var").symlink_to("tmp")
    shutil.copyfile(Path(__file__).with_suffix(".sh"),fs/"init")
    (fs/"init").chmod(0o755)
    files=subprocess.check_output(["find",".","-print0"],cwd=fs)
    with (work/"initrd").open("wb") as initrd:
        subprocess.run(["cpio","-o","-0","-H","newc","-R","0:0"],input=files,
                       stdout=initrd,cwd=fs,check=True)
    with (work/"state.raw").open("xb") as disk:
        disk.truncate(32*1024*1024)
    subprocess.run([ib/"mke2fs","-q","-F","-t","ext4","state.raw"],cwd=work,check=True)
    events=[]
    seen=set()
    last=None
    for number in range(args.cycles+1):
        marks=cycle(work,kernel,number)
        _,boot,written=marks[-1]
        if boot in seen or written==last:
            raise ValueError("Повтор загрузки или конфигурации")
        if number:
            events.append(dict(boot=boot,confirmed=last,observed=marks[0][2]))
        seen.add(boot)
        last=written
    report=power_cycles(events)
    if report["mismatch"]:
        raise ValueError(report)
    return dict(platform="QEMU ARM64 / ext4",image=hashlib.sha256(args.image.read_bytes()).hexdigest(),
                records=events,**report)


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("image",type=Path)
    p.add_argument("--cache",type=Path,default=base.ROOT/"out/virt")
    p.add_argument("--cycles",type=int,choices=range(2,11),default=3)
    args=p.parse_args()
    base.download(args.cache)
    with tempfile.TemporaryDirectory() as directory:
        print(json.dumps(run(args,Path(directory)),indent=2))

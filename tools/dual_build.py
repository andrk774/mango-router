"""Fresh offline AX3600 builds in two separate work trees and process environments."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
from zipfile import ZipFile

from release_audit import inventory, compare, impacted, verify_pair
from source_bundle import root, source, write_zip


def sha(path):
    with path.open("rb") as src:
        return hashlib.file_digest(src,"sha256").hexdigest()


def run(opts):
    target = opts.destination.resolve()
    target.mkdir(mode=0o700,parents=True,exist_ok=False)
    archive = write_zip("Source",{path:root/path for path in source},target)
    downloads = opts.downloads.resolve()
    builder = opts.builder.resolve()
    package_files = sorted([*downloads.glob("*.apk"),*downloads.glob("APKINDEX.*.tar.gz")])
    if not package_files or not any(x.suffix==".apk" for x in package_files):
        raise ValueError("Нет входных пакетов")
    expected = {p.name:sha(p) for p in package_files}
    def worker(name):
        folder=target/name
        folder.mkdir()
        with ZipFile(archive) as bundle:
            bundle.extractall(folder/"src")
        for sub in ("cache","dl","home","tmp","go","gopath"):
            (folder/sub).mkdir()
        shutil.copyfile(builder,folder/"cache"/builder.name)
        for p in package_files:
            copy=folder/"dl"/p.name
            shutil.copyfile(p,copy)
            if sha(copy)!=expected[p.name]:
                raise ValueError("Входные пакеты изменились")
        env={k:os.environ[k] for k in ("PATH","LD_LIBRARY_PATH","OPENSSL_CONF","FAKEROOTDONTTRYCHOWN") if k in os.environ}
        env.update(HOME=str(folder/"home"),TMPDIR=str(folder/"tmp"),GOCACHE=str(folder/"go"),
                   GOPATH=str(folder/"gopath"),GOMAXPROCS="2",CACHE_DIR=str(folder/"cache"),
                   MANGO_OFFLINE_DL=str(folder/"dl"),LANG="C.UTF-8",TZ="UTC",PYTHONDONTWRITEBYTECODE="1")
        with (folder/"build.log").open("wb") as log:
            subprocess.run(["bash","tools/build.sh","ax3600"],cwd=folder/"src",env=env,
                           stdout=log,stderr=subprocess.STDOUT,check=True,timeout=1200)
        out=folder/"src/out"
        image=next(out.glob("*ax3600-sysupgrade.bin"))
        verify_pair(image,out/"ax3600.manifest",out/"ax3600-metadata.json")
        return image

    with ThreadPoolExecutor(max_workers=2) as pool:
        first,second=pool.map(worker,["A","B"])
    a,b=sha(first),sha(second)
    diff=compare(inventory(first,opts.extractor),inventory(second,opts.extractor))
    result=dict(workers=2,hosts=1,source=sha(archive),builder=sha(builder),
                packages=hashlib.sha256(json.dumps(expected,sort_keys=True).encode()).hexdigest(),
                first_image=a,second_image=b,same_image=a==b,**diff)
    result["repeat"]=impacted(diff["files"])
    if not result["same_image"] and not result["first"]:
        result["first"]="archive metadata, layout or compression"
    (target/"comparison.json").write_text(json.dumps(result,indent=2)+"\n")
    print(json.dumps(result))
    if not result["same_image"] or diff["files"]:
        raise SystemExit("Сборки различаются")


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    for key in ("destination","builder","downloads","extractor"):
        p.add_argument(key,type=Path)
    run(p.parse_args())

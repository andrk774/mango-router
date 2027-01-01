"""Read-only inventory and comparison of two locally built Router images."""
import argparse
import sys
import re
from urllib.parse import urlsplit
import json
import hashlib
import subprocess
import tarfile
from pathlib import Path
from tempfile import TemporaryDirectory


FONT_EXTS = {".woff2", ".woff", ".ttf", ".otf", ".eot", ".ttc"}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check_xz(header):
    # SquashFS v4 superblock s_magic, compression, s_major.
    if (len(header)<32 or header[:4]!=b"hsqs" or
        int.from_bytes(header[20:22],"little")!=4 or
        int.from_bytes(header[28:30],"little")!=4):
        raise ValueError("AX3600 requires XZ-compressed SquashFS v4")


def inventory(image, extractor):
    files={}
    with tarfile.open(image) as archive, TemporaryDirectory() as tmp:
        base="sysupgrade-xiaomi_ax3600/"
        for member in ("CONTROL","kernel","root"):
            data=archive.extractfile(base+member).read()
            if member!="root":
                files["image/"+member]=[digest(data),len(data)]
        sq=Path(tmp)/"root"
        sq.write_bytes(data)
        unpack=Path(tmp)/"fs"
        # Compare metadata for device nodes without ever creating them on the host.
        lines = subprocess.check_output([extractor, "-lln", sq]).decode().splitlines()
        devices = [r for r in lines if " squashfs-root/dev/" in r]
        files["image/dev"] = [digest("\n".join(devices).encode()),0]
        subprocess.run([extractor,"-processors","1","-no-progress","-d",unpack,"-excludes",sq,"dev"],
                       check=True,stdout=subprocess.DEVNULL)
        for path in sorted(unpack.rglob("*")):
            key=str(path.relative_to(unpack))
            if path.is_symlink():
                body=str(path.readlink()).encode()
                kind="symlink"
            elif path.is_file():
                body=path.read_bytes()
                kind="file"
            else:
                continue
            files[key]=[digest(body),len(body),kind,path.lstat().st_mode]
    return files


def compare(before, after):
    names=sorted(set(before)|set(after))
    differences=[k for k in names if before.get(k)!=after.get(k)]
    sizes={}
    for k in differences:
        category=("fonts" if Path(k).suffix.lower() in FONT_EXTS else "panel" if k.startswith("www/mango/")
                  else "kernel" if k.startswith("image/") else "rootfs")
        sizes[category]=sizes.get(category,0)+after.get(k,[None,0])[1]-before.get(k,[None,0])[1]
    return dict(first=differences[0] if differences else None,files=differences,delta_bytes=sizes)


def verify_pair(image, manifest, metadata, profile="ax3600"):
    meta=json.loads(metadata.read_text())["mango_bundle"]
    if meta.get("profile") != profile or meta.get("board")!="xiaomi_ax3600" or meta.get("image")!=digest(image.read_bytes()) or meta.get("manifest")!=digest(manifest.read_bytes()):
        raise ValueError("Неверная пара образа и манифеста")


def component_list(bom):
    components=[]
    missing=[]
    for row in json.loads(bom.read_text())["components"]:
        names=[a["license"].get("name") or a["license"].get("id") for a in row.get("licenses",[]) if "license" in a]
        licenses=sorted({k for k in names if k and k!="NOASSERTION"})
        if not licenses:
            missing.append(row["name"])
        components.append(dict(name=row["name"],version=row["version"],licenses=licenses,
            sources=[r["url"] for r in row.get("externalReferences",[]) if r["type"] in ("website","vcs")]))
    return {"packages":components,"missing_licenses":sorted(missing)}


def impacted(names):
    tasks=set()
    for x in names:
        if "guest" in x or "stay" in x:
            tasks.update(["guest A","guest B","checkout IPv4 + IPv6"])
        if "policies" in x or "firewall" in x:
            tasks.update(["mwan3","firewall reload","rollback"])
        if x.startswith(("web/", "www/mango/")):
            tasks.add("browser UI")
        if x.startswith("stock/"):
            tasks.add("BE7000 read-only")
    return sorted(tasks)


def tree_sizes(root):
    """Measure logical bytes per path. Never resolve data paths from a package list."""
    if not root.is_dir() or root.is_symlink():
        raise ValueError("Ожидается каталог с распакованной файловой системой")
    owners = {}
    sizes = {}
    for path in root.rglob("*"):
        key = path.relative_to(root).as_posix()
        if not path.is_symlink() and not path.is_file():
            continue
        sizes[key] = path.lstat().st_size
        if (path.suffix == ".list" and not path.is_symlink()
                and path.parent.relative_to(root).as_posix() in ("lib/apk/packages", "usr/lib/opkg/info")):
            for line in path.read_text().splitlines():
                name = line.strip().lstrip("/")
                if ".." in Path(name).parts:
                    raise ValueError("Некорректный путь в списке пакета")
                owners.setdefault(name, set()).add(path.stem)
    rows = {}
    for key, size in sizes.items():
        packages = sorted(owners.get(key, ()))
        category = ("fonts" if Path(key).suffix.lower() in FONT_EXTS else
                    "resources" if key.startswith("www/mango/") else
                    "packages" if len(packages) == 1 else "shared" if packages else "unowned")
        rows[key] = dict(bytes=size, category=category, owners=packages)
    return rows


def size_report(before, after):
    """Charge both sides independently to handle package transfers and shared files."""
    previous, current = tree_sizes(before), tree_sizes(after)
    changed = {}
    totals = {}
    packages = {}
    for name in sorted(previous.keys() | current.keys()):
        old, new = previous.get(name), current.get(name)
        if old == new:
            continue
        delta = 0
        for row, sign in ((old, -1), (new, 1)):
            if row is None:
                continue
            value = sign * row["bytes"]
            category = row["category"]
            totals[category] = totals.get(category, 0) + value
            if category == "packages":
                owner, = row["owners"]
                packages[owner] = packages.get(owner, 0) + value
            delta += value
        changed[name] = dict(before=old, after=new, delta_bytes=delta)
    return dict(logical_delta_bytes=sum(totals.values()), categories=totals, packages=packages, files=changed)


def web_url(url):
    if not isinstance(url, str) or any(c.isspace() or ord(c) < 32 for c in url):
        return False
    try:
        parts = urlsplit(url)
        return (parts.scheme in ("http", "https") and bool(parts.hostname)
                and parts.username is None and parts.port != 0 and "\\" not in url)
    except ValueError:
        return False


def openwrt_sources(path):
    """Use ImageBuilder package records, matching only an unambiguous upstream version."""
    records = {}
    if path:
        for block in re.split(r"^Package: ", path.read_text(), flags=re.MULTILINE)[1:]:
            lines = block.split("@@", 1)[0].splitlines()
            fields = dict(line.split(": ", 1) for line in lines[1:] if ": " in line)
            version = fields.get("Version", "")
            key = (lines[0], re.sub(r"-r[0-9]+$", "", version))
            records.setdefault(key, set()).add((version, fields.get("URL"), fields.get("Source")))
    return records


def provenance(bom, package, packageinfo=None, archives=None):
    index = {}
    if archives:
        for line in archives.read_text().splitlines():
            if not line:
                continue
            if not web_url(line):
                raise ValueError("Недопустимый адрес архива")
            name = Path(urlsplit(line).path).name
            if not name or index.setdefault(name, line) != line:
                raise ValueError("Неоднозначный адрес архива")
    metadata = openwrt_sources(packageinfo)
    output = []
    for row in json.loads(bom.read_text())["components"]:
        if row["name"] != package:
            continue
        refs = row.get("externalReferences", [])
        projects = {r["url"] for r in refs if r["type"] in ("website", "vcs") and web_url(r.get("url"))}
        sources = []
        for commit in row.get("pedigree", {}).get("commits", []):
            if commit.get("uid") and web_url(commit.get("url")):
                sources.append(dict(revision=commit["uid"], url=commit["url"], via="CycloneDX pedigree"))
        options = metadata.get((package, row["version"]), set())
        release = archive = None
        if len(options) == 1:
            release, website, archive = next(iter(options))
            if web_url(website):
                projects.add(website)
            if archive and archive in index:
                sources.append(dict(revision=row["version"], url=index[archive], via="OpenWrt Source + index"))
        output.append(dict(name=package, version=row["version"], package_release=release,
                           projects=sorted(projects), archive=archive, sources=sources,
                           ambiguous_metadata=len(options)>1, missing_source=not sources))
    if not output:
        raise ValueError("Компонент отсутствует в CycloneDX")
    return output


def report_command(args):
    cli = argparse.ArgumentParser(description="Локальные отчёты по файлам и источникам")
    sub = cli.add_subparsers(dest="report", required=True)
    size = sub.add_parser("size")
    size.add_argument("before", type=Path)
    size.add_argument("after", type=Path)
    source = sub.add_parser("source")
    source.add_argument("bom", type=Path)
    source.add_argument("package")
    source.add_argument("--packageinfo", type=Path)
    source.add_argument("--archives", type=Path)
    opts = cli.parse_args(args)
    if opts.report == "size":
        return size_report(opts.before, opts.after)
    return provenance(opts.bom, opts.package, opts.packageinfo, opts.archives)


if __name__=="__main__":
    if len(sys.argv) > 1 and sys.argv[1] in ("source", "size"):
        print(json.dumps(report_command(sys.argv[1:]), ensure_ascii=False, indent=2))
        raise SystemExit(0)
    p=argparse.ArgumentParser(description=__doc__, epilog="Additional local reports: size BEFORE AFTER, source BOM PACKAGE. Run each with --help.")
    p.add_argument("a",type=Path)
    p.add_argument("b",type=Path)
    p.add_argument("--extractor",required=True,type=Path)
    args=p.parse_args()
    result=compare(inventory(args.a,args.extractor),inventory(args.b,args.extractor))
    result["same_image"]=digest(args.a.read_bytes())==digest(args.b.read_bytes())
    result["repeat"]=impacted(result["files"])
    print(json.dumps(result,ensure_ascii=False,indent=2))

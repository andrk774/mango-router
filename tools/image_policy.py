"""Read only RPC ACLs and LuCI menu JSON from an AX3600 SquashFS."""
import json
import subprocess
from pathlib import Path


def unique(entries):
    data = {}
    for key, value in entries:
        if key in data:
            raise ValueError(f"Duplicate key in image data: {key}")
        data[key] = value
    return data


def verify_tables(tables, modules, lite=False):
    granted, paths = set(), set()
    for path, raw in tables.items():
        obj = json.loads(raw, object_pairs_hook=unique)
        if not isinstance(obj, dict):
            raise ValueError(f"Unexpected root: {path}")
        if path.startswith("usr/share/luci/menu.d/"):
            paths.update(k for k, v in obj.items() if isinstance(v, dict) and v)
            continue
        if "unauthenticated" not in obj:
            continue
        public = obj["unauthenticated"]
        if not isinstance(public, dict) or set(public) - {"description", "read"}:
            raise ValueError(f"Unexpected guest ACL: {path}")
        read = public.get("read")
        if not isinstance(read, dict) or set(read) != {"ubus"} or not isinstance(read["ubus"], dict):
            raise ValueError(f"Only reviewed guest methods are allowed: {path}")
        for name, methods in read["ubus"].items():
            if not isinstance(methods, list) or not methods:
                raise ValueError(f"Invalid guest RPC list: {path}")
            for method in methods:
                if not isinstance(method, str):
                    raise ValueError(f"Unexpected RPC type: {path}")
                granted.add((name, method))
    expected = {("session","access"),("session","login"),("luci","getFeatures")}
    if granted != expected:
        raise ValueError("Unexpected anonymous RPC permissions")
    required = {"admin/" + path for path in modules if not (lite and path == "services/nlbw")}
    required.add("admin/system/admin/password")
    if required - paths:
        raise ValueError(f"Missing LuCI routes: {sorted(required-paths)}")
    if lite and "admin/services/nlbw" in paths:
        raise ValueError("Unexpected statistics menu in Lite")
    return len(required), len(granted)


def read_image(tool, squash):
    def run(*args):
        return subprocess.check_output([tool, "-processors", "1", *args])
    listing = run("-lln", squash).decode().splitlines()
    tables = {}
    for line in listing:
        parts = line.split(maxsplit=5)
        if len(parts) != 6:
            continue
        name = parts[5].removeprefix("squashfs-root/")
        if not name.startswith(("usr/share/rpcd/acl.d/", "usr/share/luci/menu.d/")):
            continue
        if not parts[0].startswith("-") or parts[1]!="0/0" or not name.endswith(".json"):
            raise ValueError(f"Unreviewed file or owner in image: {name}")
        if name in tables:
            raise ValueError(f"Duplicate image entry: {name}")
        tables[name] = run("-cat", squash, name)
    return tables

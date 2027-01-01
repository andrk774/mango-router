"""Offline AX3600 web bundle and permissions check, before image creation."""
from panel_pack import packed
import json
import os
from pathlib import Path
import re

root = Path(__file__).resolve().parents[1]
baseline = json.loads((root/"build/panel-baseline.json").read_text())
sizes = {f"web/{file.name}":len(packed(file)) for file in (root/"web").iterdir() if file.is_file()}
budget = int(os.getenv("PANEL_BUDGET_BYTES", str(512*1024)))
if sum(sizes.values()) > budget:
    for name in sorted(sizes.keys() | baseline.keys()):
        print(name, sizes.get(name,0), f"{sizes.get(name,0)-baseline.get(name,0):+d}")
    raise SystemExit("Panel exceeds byte budget")
roles = json.loads((root/"overlay/usr/share/rpcd/acl.d/mango-router.json").read_text())
role = roles["mango-router"]
role.pop("description")
if list(roles) != ["mango-router"] or role != {"write":{"ubus":{
    "uci":["rollback","revert"], "session":["destroy"],
    "mango":["telemetry","probe","stay","issue","extend","reissue","checkout","wake"]
}}}:
    raise SystemExit("Review changed permissions in the router overlay")
packages = (root/"build/ax3600.packages").read_text().split()
modules = dict.fromkeys(["network/network","network/wireless","system/admin",
                         "system/flash","system/package-manager","system/reboot"],"luci-ssl")
modules.update({"status/wireguard":"luci-proto-wireguard", "network/mwan3":"luci-app-mwan3",
                "network/sqm":"luci-app-sqm", "services/nlbw":"luci-app-nlbwmon",
                "services/pbr":"luci-app-pbr", "services/adblock-fast":"luci-app-adblock-fast"})
paths = set(re.findall(r'"((?:status|network|services|system)/[^"]+)"',(root/"web/app.js").read_text()))
for path in paths | modules.keys():
    if path not in paths or modules.get(path) not in packages:
        raise SystemExit("Check route and package: " + path)
print(sum(sizes.values()),"panel bytes,",len(paths),"LuCI links, RPC policy OK")

lite = (root / "build/ax3600-lite.packages").read_text().split()
if set(lite) != set(packages) - {"luci-app-nlbwmon"}:
    raise SystemExit("Unexpected Lite package changes")

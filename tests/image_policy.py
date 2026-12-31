"""Optional argument pair: path to unsquashfs4, then trusted AX3600 sysupgrade."""
import json
import sys
import tarfile
from pathlib import Path
from tempfile import TemporaryDirectory
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"tools"))
from image_policy import read_image,verify_tables
from panel_check import modules

acl="usr/share/rpcd/acl.d/"
menu="usr/share/luci/menu.d/"
def fixture():
    paths={"admin/"+path:{"title":"Lab"} for path in list(modules)+["system/admin/password"]}
    public={"unauthenticated":{"read":{"ubus":{"session":["access","login"],"luci":["getFeatures"]}}}}
    return {menu+"module.json":json.dumps(paths),acl+"public.json":json.dumps(public)}
if len(sys.argv)==3:
    with TemporaryDirectory() as folder:
        squash=Path(folder)/"root"
        with tarfile.open(sys.argv[2]) as archive:
            data=archive.extractfile("sysupgrade-xiaomi_ax3600/root").read(64000001)
            assert len(data)<64000001
            squash.write_bytes(data)
        tables=read_image(Path(sys.argv[1]),squash)
else:
    tables=fixture()
assert verify_tables(tables,modules)==(13,3)

def reject(data,reason):
    try:
        verify_tables(data,modules)
    except ValueError as error:
        assert reason in str(error),error
    else:
        raise AssertionError(reason)
for payload in [
    {"write":{"ubus":{"mango":["issue"]}}},
    {"read":{"file":{"/etc":["list"]}}},
    {"read":{"ubus":{"*":["*"]}}},
    {"read":{"ubus":{"mango":["telemetry"]}}},
]:
    reject({**tables,acl+"extra.json":json.dumps({"unauthenticated":payload})},"guest" if "write" in payload or "file" in payload["read"] else "anonymous")
reject({**tables,acl+"bad.json":'{"unauthenticated":{},"unauthenticated":{}}'},"Duplicate")
lite={}
for name,raw in tables.items():
    obj=json.loads(raw)
    if name.startswith(menu):
        obj={k:v for k,v in obj.items() if not k.startswith("admin/services/nlbw")}
    lite[name]=json.dumps(obj)
reject(lite,"Missing")
assert verify_tables(lite,modules,lite=True)==(12,3)
print("PASS reviewed anonymous RPC surface, all 13 LuCI links and negative cases", "SquashFS" if len(sys.argv)==3 else "fixture")

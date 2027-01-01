"""Exercise the ARM64 rpcd, uhttpd and ubusd from the final image.
Use disposable credentials and network fixtures in a temporary filesystem.
Only 127.0.0.1 is bound, and no network services are reconfigured.
"""

from contextlib import ExitStack
from pathlib import Path
import os
import json
import subprocess
import tempfile
import time
import socket
import secrets
import shutil
import tarfile
from urllib.request import build_opener, ProxyHandler, Request

with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
    fs = Path(tmp) / "fs"
    ib = Path(os.environ["IB_DIR"])
    sq = Path(tmp) / "squashfs"
    default = Path(__file__).resolve().parents[1] / "out/mango-router-0.1.0-ax3600-sysupgrade.bin"
    image = Path(os.getenv("MANGO_TEST_IMAGE", default))
    with tarfile.open(image) as archive:
        sq.write_bytes(archive.extractfile("sysupgrade-xiaomi_ax3600/root").read())
    emu = shutil.which(os.environ.get("QEMU", "qemu-aarch64-static"))
    if not emu:
        raise RuntimeError("Specify QEMU=/path/to/qemu-aarch64-static")
    u = ib / "staging_dir/host/bin/unsquashfs4"
    subprocess.run(
        [u, "-no-progress", "-d", fs, sq, "lib", "usr", "www", "sbin", "bin", "etc"],
        check=True,
        stdout=subprocess.DEVNULL,
    )
    assert (fs / "usr/share/rpcd/acl.d/mango-router.json").is_file()
    # Run the actual ARM helper without requiring a global binfmt_misc entry.
    # Only the temporary test filesystem contains this native exec wrapper.
    plugin = fs / "usr/libexec/rpcd/mango"
    plugin.rename(fs / "usr/libexec/mango-arm")
    subprocess.run(
        ["cc", "-static", "-O2", "-x", "c", "-", "-o", plugin],
        input=b"""
#include <unistd.h>
int main(int argc, char **argv) {
    if (argc == 2 || argc == 3)
        execl("/qemu", "/qemu", "/usr/libexec/mango-arm", argv[1], argv[2], NULL);
    return 1;
}
""",
        check=True,
    )
    (fs / "tmp/sysinfo").mkdir(parents=True)
    (fs / "tmp/sysinfo/board_name").write_text("xiaomi,ax3600")
    sock = "/var/run/ubus/ubus.sock"
    (fs / "var/run/rpcd").mkdir(parents=True)
    (fs / "var/run/ubus").mkdir(parents=True)
    (fs / "tmp/.uci").mkdir(parents=True)
    secret = secrets.token_hex(12)
    pw = (
        subprocess.check_output(
            ["openssl", "passwd", "-6", "-stdin"], input=secret.encode()
        )
        .decode()
        .strip()
    )
    (fs / "etc/config/rpcd").write_text(
        "config login\n option username 'fixture'\n option password '"
        + pw
        + "'\n list read '*'\n list write '*'\n"
        + "".join(f"config login\n option username 'desk{room}'\n option password '{pw}'\n list write 'mango-desk-{room}'\n" for room in ("a","b"))
    )
    (fs / "etc/config/wireless").write_text(
        "config wifi-device 'radio0'\n option disabled '1'\n option band '2g'\nconfig wifi-iface 'ap'\n option ssid 'old'\n option device 'radio0'\n option mode 'ap'\n"
    )
    q = [
        "bwrap",
        "--unshare-user",
        "--uid",
        "0",
        "--gid",
        "0",
        "--unshare-ipc",
        "--unshare-uts",
        "--die-with-parent",
        "--bind",
        fs,
        "/",
        "--ro-bind",
        "/proc",
        "/proc",
        "--dev",
        "/dev",
        "--ro-bind",
        emu,
        "/qemu",
        "--",
        "/qemu",
    ]

    def start(bin, *args):
        p = subprocess.Popen(
            [*q, "/" + bin, *args],
            cwd=fs,
            stderr=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
        )
        stack.callback(p.wait, 3)
        stack.callback(p.terminate)
        time.sleep(0.55)
        if p.poll() is not None:
            raise RuntimeError(p.returncode, p.stderr.read()[-1160:])

    start("sbin/ubusd", "-s", sock)
    assert (fs / sock[1:]).is_socket()
    start("sbin/rpcd", "-s", sock)
    # Under parallel emulation rpcd can be alive while discovering plug-ins.
    cli=next("/"+k for k in ("bin/ubus","sbin/ubus","usr/bin/ubus") if (fs/k).exists())
    subprocess.run([*q,cli,"-s",sock,"-t","20","wait_for","session","uci","mango"],
                   cwd=fs,check=True,timeout=25)
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        addr = "127.0.0.1:" + str(s.getsockname()[1])
    start("usr/sbin/uhttpd", "-f", "-p", addr, "-h", "/www", "-u", "/ubus", "-U", sock)
    opener = build_opener(ProxyHandler({}))

    def call(id, obj, meth, params, denied=False):
        data = json.dumps(
            dict(jsonrpc="2.0", id=9, method="call", params=[id, obj, meth, params])
        ).encode()
        r = opener.open(
            Request(
                "http://" + addr + "/ubus",
                headers={"Content-Type": "application/json"},
                data=data,
            ),
            timeout=3,
        )
        res = json.loads(r.read())
        if denied or (obj in {"uci", "mango"} and id == "0" * 32):
            assert (
                res.get("error", {}).get("code") == -32002
                or res.get("result", [0])[0] == 6
            ), (obj,meth,res.get("error",{}).get("code"),res.get("result",[None])[0])
            return
        assert "result" in res, (obj, meth, res.get("error", {}).get("code"))
        return res["result"]

    call("0" * 32, "mango", "telemetry", {})
    call("0" * 32, "mango", "stay", {"room":"B"})
    call("0" * 32, "mango", "probe", {"consent": True})
    call("0" * 32, "mango", "issue", {"revision": "x", "until": 1})
    call("0" * 32, "uci", "rollback", {})
    call("0" * 32, "uci", "get", dict(config="firewall"))
    res = call(
        "0" * 32,
        "session",
        "login",
        dict(username="fixture", password=secret, timeout=600),
    )
    token = res[1]["ubus_rpc_session"]
    for room,other in (("a","b"),("b","a")):
        auth=call("0"*32,"session","login",dict(username="desk"+room,password=secret,timeout=300))
        desk=auth[1]["ubus_rpc_session"]
        own=call(desk,"mango","desk_"+room+"_stay",{})[1]
        assert own.get("room","") == ("" if room=="a" else "B")
        assert own["revision"] and "key" not in own
        for op in ("stay","checkout","issue","reissue","extend"):
            call(desk,"mango","desk_"+other+"_"+op,{},denied=True)
            call(desk,"mango",op,{},denied=True)
        call(desk,"mango","telemetry",{},denied=True)
        call(desk,"uci","get",dict(config="wireless"),denied=True)
    print("PASS room-specific RPC methods, no other room, UCI or telemetry")
    # No WLAN or dynamic firewall exists in this filesystem.
    stay = call(token, "mango", "stay", {})
    assert stay[0] == 0 and stay[1]["problem"] == "setup", stay
    assert "key" not in stay[1]
    assert call(token, "mango", "issue", {"revision": stay[1]["revision"], "until": 1})[1]["problem"] == "setup"
    bill = fs / "var/run/mango-billing.json"
    bill.write_text(json.dumps({"observed": int(time.time()), "kopecks": 245}))
    bill.chmod(0o600)
    assert "balance" not in call(token, "mango", "probe", {"consent": False})[1]
    assert call(token, "mango", "probe", {"consent": True})[1]["balance"]["kopecks"] == 245
    for mode in (0o644, 0o700, 0o400):
        bill.chmod(mode)
        assert not call(token, "mango", "probe", {"consent": True})[1].get("balance")
    bill.chmod(0o600)
    bill.rename(bill.with_suffix(".real"))
    bill.symlink_to("mango-billing.real")
    assert not call(token, "mango", "probe", {"consent": True})[1].get("balance")
    print("PASS ARM64 rpcd guest ACL, missing BSS, consent and adapter permissions")
    assert call(token, "uci", "get", dict(config="firewall"))[1]["values"]
    assert call(token, "uci", "changes", {})[0] == 0

    def u(method, **args):
        res = call(token, "uci", method, args)
        assert res[0] == 0
        return res[1] if len(res) > 1 else {}

    def ssid():
        return u("get", config="wireless")["values"]["ap"]["ssid"]

    assert ssid() == "old"
    for action in ["rollback", "timeout", "confirm"]:
        u("set", config="wireless", section="ap", values={"ssid": "new"})
        u("apply", rollback=True, timeout=2 if action == "timeout" else 90)
        assert ssid() == "new"
        if action == "timeout":
            time.sleep(2.5)
        else:
            u(action)
        if action != "confirm":
            u("revert", config="wireless")
            assert ssid() == "old"
        else:
            assert ssid() == "new"
        assert not u("changes")["changes"]
        print("PASS ARM64 rpcd: apply +", action, "and no staged changes")
    name = "mango_block_02aabbccddee"
    mac = "02:AA:BB:CC:DD:EE"
    u(
        "add",
        config="firewall",
        type="rule",
        name=name,
        values={
            "name": "Mango " + mac,
            "src": "lan",
            "dest": "wan",
            "proto": "all",
            "src_mac": mac,
            "target": "REJECT",
        },
    )
    assert u("get", config="firewall")["values"][name]["src_mac"] == mac
    u("delete", config="firewall", section=name)
    u("revert", config="firewall")
    assert call(token, "session", "destroy", {})[0] == 0
    print(
        "PASS ARM64 uHTTPd/ubusd/rpcd: guest denied, login, UCI firewall rule creation/deletion and logout"
    )

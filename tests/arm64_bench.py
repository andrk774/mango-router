"""Test the recorder against real Linux counters and authenticated RPC in disposable ARM64 guests."""

import argparse
import hashlib
import json
import secrets
import shutil
import subprocess
import tempfile
from functools import partial
from itertools import pairwise
from pathlib import Path

import arm64_lab as base


def prepare(fs, env, *, mode, artifacts):
    base.run(
        [
            "go",
            "build",
            "-trimpath",
            "-buildvcs=false",
            "-ldflags=-s -w",
            "-o",
            fs / "recorder",
            "./tools",
        ],
        cwd=base.ROOT,
        env=env,
    )
    artifacts["program"] = hashlib.sha256((base.ROOT / "tests/arm64_bench.sh").read_bytes()).hexdigest()
    artifacts["recorder"] = hashlib.sha256((fs / "recorder").read_bytes()).hexdigest()
    shutil.copyfile(base.ROOT / "tests/arm64_bench.sh", fs / "scenario")
    (fs / "scenario").chmod(0o755)
    (fs / "bench-mode").write_text(mode)
    if mode.startswith("poll"):
        # A temporary rpcd test account lives only in the volatile guest.
        pw = secrets.token_hex(16)
        verifier = (
            subprocess.check_output(
                ["openssl", "passwd", "-6", "-stdin"], input=pw.encode()
            )
            .decode()
            .strip()
        )
        (fs / "etc/config/rpcd").write_text(
            "config login\n option username 'observer'\n"
            f" option password '{verifier}'\n list read '*'\n list write 'mango-router'\n"
        )
        login = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "call",
            "params": [
                "0" * 32,
                "session",
                "login",
                {"username": "observer", "password": pw, "timeout": 600},
            ],
        }
        (fs / "login").write_text(json.dumps(login))


def verify(output, *, mode, destination, artifacts=None):
    if "PASS bench " + mode not in output or "EOT" not in output:
        raise SystemExit("Incomplete ARM64 bench " + mode)
    if mode=="dual":
        if "PASS IPv4 and IPv6 controls" not in output or "PASS checkout blocks both families" not in output:
            raise SystemExit("Missing dual-stack controls")
        return
    if mode=="handover":
        for event in ("new TCP via backup", "old TCP interrupted", "observed DHCP source 31", "observed DHCP source 32"):
            if "PASS "+event not in output.splitlines():
                raise SystemExit("Missing handover observation "+event)
        return
    measurements={}
    if mode == "flow":
        for profile in ("plain","offload"):
            key = f"DATA {profile} verified payload 1048576 slow path bytes "
            values = [int(s[len(key):]) for s in output.splitlines() if s.startswith(key)]
            if len(values)!=1 or not (values[0]>=1048576 if profile=="plain" else 0<values[0]<524288):
                raise SystemExit("Unverified flow offload mode")
            measurements[profile]={"slowBytes":values[0],"engine":"software" if profile=="offload" else "plain"}
    logs = {}
    for line in output.splitlines():
        if line.startswith("SAMPLE "):
            _, name, row = line.split(" ", 2)
            logs.setdefault(name, []).append(json.loads(row))
    if mode == "routes":
        report = [
            json.loads(line)
            for line in output.splitlines()
            if line.startswith('{"Restarts"')
        ]
        if (
            len(report) != 1
            or report[0]["Returns"] != 10
            or report[0]["LostCycles"]
            or not report[0]["Complete"]
            or output.count("DATA confirmed return ") != 10
        ):
            raise SystemExit("Unconfirmed virtual failover")
    expected = {"plain", "offload"} if mode == "flow" else {mode}
    count = {"flow": 9, "routes": 44}.get(mode, 36)
    if mode.startswith("poll"):
        clients = int(mode[-1])
        activity=[s for s in output.splitlines() if s.startswith("DATA interval ")]
        expected_calls={f"DATA interval {i} observer {j}" for i in range(6) for j in range(1,clients+1)}
        if len(activity)!=len(expected_calls) or set(activity)!=expected_calls:
            raise SystemExit("Missing active client in a telemetry interval")
        if (
            f"DATA authenticated clients {clients}" not in output.splitlines()
            or f"DATA completed telemetry calls {clients * 6}"
            not in output.splitlines()
        ):
            raise SystemExit("Incomplete telemetry trial")
    if set(logs) != expected or any(len(rows) != count for rows in logs.values()):
        raise SystemExit("Missing observations")
    for name, rows in logs.items():
        if any(
            b["time"] <= a["time"] or b["boot"] != a["boot"] for a, b in pairwise(rows)
        ):
            raise SystemExit("Inconsistent measurements")
        if any(
            row.get("noCounters")
            or row["primary"] != "eth1"
            or row["spare"] != "wwan0"
            or row["ifIndex"] != rows[0]["ifIndex"]
            for row in rows
        ):
            raise SystemExit("Interface changed during trial")
        if mode == "flow":
            total = sum(rows[-1][key] - rows[0][key] for key in ("rx", "tx"))
            if total < 1048576:
                raise SystemExit(f"Missing bytes on {name}")
        if destination:
            destination.mkdir(mode=0o700, parents=True, exist_ok=True)
            capture=destination / (name + ".jsonl")
            with capture.open("x") as target:
                for row in rows:
                    print(json.dumps(row, separators=(",", ":")), file=target)
            if mode=="flow" and artifacts is not None:
                measurements[name]["sha256"]=hashlib.sha256(capture.read_bytes()).hexdigest()
                artifacts["measurements"]=measurements
        print(
            name,
            len(rows),
            "observations, minimum KiB",
            min(x["freeKiB"] for x in rows),
        )


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("image", type=Path)
    cli.add_argument("mode", choices=("flow", "poll1", "poll5", "routes","handover","dual"))
    cli.add_argument("--cache", type=Path, default=base.ROOT / "out/virt")
    cli.add_argument("--output", type=Path)
    cli.set_defaults(load=False, vpn=False, config=None, bursts=False)
    args = cli.parse_args()
    artifacts={"image":hashlib.sha256(args.image.read_bytes()).hexdigest(),"mode":args.mode}
    print("Image", artifacts["image"])
    base.download(args.cache)
    with tempfile.TemporaryDirectory() as tmp:
        base.lab(
            args,
            Path(tmp),
            prepare=partial(prepare, mode=args.mode,artifacts=artifacts),
            verify=partial(verify, mode=args.mode, destination=args.output, artifacts=artifacts),
        )
    if args.mode=="flow":
        artifacts["payload"]=1048576
    print(json.dumps(artifacts,sort_keys=True))
    if args.output:
        args.output.mkdir(mode=0o700,parents=True,exist_ok=True)
        with (args.output/(args.mode+"-report.json")).open("x") as report:
            json.dump(artifacts,report,sort_keys=True)

"""Observer-side checks. All test network endpoints are ephemeral loopback sockets."""
from argparse import ArgumentParser
from contextlib import ExitStack
import hashlib
import json
import math
import re
from pathlib import Path
from socket import AF_INET, SOCK_DGRAM, SOCK_STREAM, socket
from time import monotonic, sleep


def finite(value):
    if type(value) not in (float, int) or not math.isfinite(value) or value < 0:
        raise ValueError("Недопустимое измерение")
    return value


def compare_load(profile, state):
    low, high = map(finite, profile["perCore"])
    if high < low or type(state["cores"]) != int or state["cores"] < 1:
        raise ValueError("Проверьте диапазон нагрузки и число ядер")
    value = finite(state["load"]) / state["cores"]
    return {"perCore":value, "inRange":low <= value <= high}


def power_cycles(events):
    # Require a matching pre-power-off baseline for every independent reboot.
    seen, checks = set(), []
    for event in events:
        boot = event["boot"]
        if not isinstance(boot, str) or not boot or boot in seen:
            raise ValueError("Повтор или отсутствие идентификатора загрузки")
        seen.add(boot)
        for k in ("confirmed", "observed"):
            if not isinstance(event[k], str) or len(event[k]) != 64 or not all(c in "0123456789abcdef" for c in event[k]):
                raise ValueError("Нужна контрольная сумма SHA-256")
        checks.append(event["confirmed"] == event["observed"])
    if len(checks) < 2:
        raise ValueError("Нужны данные как минимум двух независимых загрузок")
    return {"boots":len(checks), "mismatch":[i+1 for i,ok in enumerate(checks) if not ok]}


def sockets_for(stack, kind):
    s = stack.enter_context(socket(AF_INET, kind))
    s.settimeout(1)
    s.bind(("127.0.0.1",0))
    return s


def replay(data):
    """Send independent stream IDs through a controlled loopback delay queue."""
    events = []
    for channel in ("up","down"):
        spec = data[channel]
        if type(spec) != list or not 1 <= len(spec) <= 100:
            raise ValueError("Укажите 1–100 пакетов на направление")
        for i, delay in enumerate(spec):
            if delay is not None:
                if type(delay) != int or not 0 <= delay <= 1000:
                    raise ValueError("Задержка 0–1000 мс или null для потери")
                events.append((i*10+delay,channel,i))
    with ExitStack() as stack:
        server = sockets_for(stack, SOCK_STREAM)
        server.listen(1)
        tcp = sockets_for(stack, SOCK_STREAM)
        tcp.connect(server.getsockname())
        peer = stack.enter_context(server.accept()[0])
        peer.settimeout(1)
        tcp.sendall(b"T")
        if peer.recv(1)!=b"T":
            raise ValueError("Не прошёл контроль TCP")
        src, dst = (sockets_for(stack, SOCK_DGRAM) for _ in range(2))
        src.connect(dst.getsockname())
        dst.connect(src.getsockname())
        start = monotonic()
        output = {k:{"received":[],"missing":[],"arrivalMs":[]} for k in ("up","down")}
        for deadline, channel, index in sorted(events):
            sleep(max(0, start + deadline/1000 - monotonic()))
            sender, receiver = (src,dst) if channel=="up" else (dst,src)
            sender.send(bytes([index]))
            which, = receiver.recv(1)
            output[channel]["received"].append(which)
            output[channel]["arrivalMs"].append(round((monotonic()-start)*1000,2))
        for name, result in output.items():
            result["missing"] = sorted(set(range(len(data[name])))-set(result["received"]))
        return {"transport":"loopback","tcp":True,"udp":output,
                "input":{k:data[k] for k in output},
                "silent":[k for k,r in output.items() if not r["received"]]}


def confirmed_mode(evidence,payload):
    if not isinstance(evidence,dict) or type(payload)!=int or payload<=0:
        return None
    engine=evidence.get("engine")
    # An enabled switch alone is insufficient. Hardware needs an independently
    # collected per-flow counter from the accelerator rather than a CPU estimate.
    value=evidence.get("acceleratedBytes" if engine=="hardware" else "slowBytes")
    if type(value)!=int:
        return None
    if (engine=="plain" and value>=payload or engine=="software" and 0<value*2<payload
            or engine=="hardware" and value*2>=payload):
        return engine
    return None


def samples_for_mode(data):
    try:
        samples = [json.loads(line) for line in data.splitlines()]
    except (ValueError, RecursionError):
        return None
    if len(samples)!=9 or any(not isinstance(row,dict) for row in samples):
        return None
    for row in samples:
        if row.get("noCounters"):
            return None
        for key in ("time","rx","tx","freeKiB","ifIndex"):
            if type(row.get(key))!=int or row[key]<0:
                return None
        for key in ("bench","boot"):
            if not isinstance(row.get(key),str) or not row[key]:
                return None
        if not row["ifIndex"] or any(row[k]!=samples[0][k] for k in ("bench","boot","ifIndex")):
            return None
    if any(b["time"]<=a["time"] or b["rx"]<a["rx"] or b["tx"]<a["tx"]
           for a,b in zip(samples,samples[1:])):
        return None
    return samples


def comparison(full, lite):
    rows = []
    seen = set()
    for folder in (full,lite):
        meta=json.loads((folder / "flow-report.json").read_text())
        if (not isinstance(meta,dict) or meta.get("mode") != "flow" or
            not isinstance(meta.get("measurements",{}),dict)):

            raise ValueError("Требуется flow")
        runs={}
        excluded=[]
        for mode,expected in (("plain","plain"),("offload","software"),("hardware","hardware")):
            evidence=meta.get("measurements",{}).get(mode)
            file=folder / f"{mode}.jsonl"
            if mode=="hardware" and not file.exists() and evidence is None:
                continue
            if (not file.is_file() or file.is_symlink() or file.stat().st_size>1024*1024 or
                confirmed_mode(evidence,meta.get("payload"))!=expected):
                excluded.append(mode)
                continue
            data=file.read_bytes()
            if evidence.get("sha256")!=hashlib.sha256(data).hexdigest():
                excluded.append(mode)
                continue
            samples=samples_for_mode(data)
            if not samples or evidence["sha256"] in seen:
                excluded.append(mode)
                continue
            seen.add(evidence["sha256"])
            runs[mode]={"engine":expected,"minKiB":min(s["freeKiB"] for s in samples),
                        "wireBytes":sum(samples[-1][k]-samples[0][k] for k in ("rx","tx"))}
        rows.append({"image":meta.get("image"),"recorder":meta.get("recorder"),
                     "program":meta.get("program"),"payload":meta.get("payload"),"runs":runs,"excluded":excluded})
    a,b=rows
    return {"comparable": bool(not a["excluded"] and not b["excluded"] and
               set(a["runs"])==set(b["runs"]) and {"plain","offload"}<=set(a["runs"]) and
               all(isinstance(row[k],str) and re.fullmatch("[0-9a-f]{64}",row[k])
                   for row in rows for k in ("image","recorder","program")) and
               a["program"]==b["program"] and a["recorder"]==b["recorder"]
               and a["image"]!=b["image"] and a["payload"]==b["payload"]==1048576 and
               all(x["wireBytes"]>=1048576 for row in rows for x in row["runs"].values())),
            "first":a,"second":b}


def read(file):
    return json.loads(file.read_text())


if __name__=="__main__":
    parser=ArgumentParser(description=__doc__)
    sub=parser.add_subparsers(dest="mode",required=True)
    for command in ("power","replay","load","compare"):
        task=sub.add_parser(command)
        task.add_argument("source",type=Path)
        if command in ("load","compare"):
            task.add_argument("second",type=Path)
    args=parser.parse_args()
    if args.mode=="power":
        result=power_cycles(read(args.source))
    elif args.mode=="load":
        result=compare_load(read(args.source),read(args.second))
    elif args.mode=="compare":
        result=comparison(args.source,args.second)
    else:
        result=replay(read(args.source))
    print(json.dumps(result,ensure_ascii=False,indent=2))

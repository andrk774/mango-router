from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from observer import compare_load, comparison, confirmed_mode, power_cycles, replay

def reject(fn,*args):
    try:
        fn(*args)
    except ValueError:
        return
    raise AssertionError(fn.__name__)

samples = {"up":[42,0,5,None],"down":[None]*4}
for _ in range(2):
    out=replay(samples)
    assert out["silent"]==["down"] and out["tcp"]
    assert out["udp"]["up"]["received"] == [1,2,0]
    assert out["udp"]["up"]["missing"] == [3]
    assert out["input"]==samples
assert not replay({"up":[1],"down":[0]})["silent"]
reject(replay, {"up":[True],"down":[0]})
reject(replay, {"up":[-1],"down":[]})
profile={"perCore":[0,0.7]}
assert compare_load(profile,dict(load=2,cores=4))["inRange"]
assert not compare_load(profile,dict(load=2,cores=1))["inRange"]
reject(compare_load,profile,dict(load=2,cores=0))
observations=[]
for i in range(5):
    digest=sha256(f"test {i//2}".encode()).hexdigest()
    observations.append(dict(boot=str(i),confirmed=digest,observed=digest))
assert power_cycles(observations)["mismatch"]==[]
observations[2]["observed"]=observations[1]["confirmed"]
assert power_cycles(observations)["mismatch"]==[3]
reject(power_cycles, observations[:1])
reject(power_cycles, observations*2)
print("PASS loopback TCP, bidirectional UDP with delay, loss and reordering, per-core reference, boot record checks")

assert confirmed_mode({"engine":"hardware","acceleratedBytes":1048576},1048576)=="hardware"
assert confirmed_mode({"engine":"hardware","slowBytes":1},1048576) is None
assert confirmed_mode({"engine":"software","slowBytes":1048576},1048576) is None
assert confirmed_mode({"engine":"hardware","acceleratedBytes":True},1) is None
assert confirmed_mode({"engine":"automatic"},1048576) is None
with TemporaryDirectory() as testdir:
    dest=Path(testdir)
    a,b=dest/"A",dest/"B"
    for folder in (a,b):
        folder.mkdir()
        meta=dict(mode="flow",payload=1048576,image=sha256(folder.name.encode()).hexdigest(),recorder="a"*64,
                  program="b"*64,measurements={})
        for k,mode,slow in [("plain","plain",1050000),("offload","software",128)]:
            capture=folder/(k+".jsonl")
            capture.write_text("".join(json.dumps(dict(time=i,rx=i*150000,tx=i,boot=folder.name,bench=folder.name+k,
                 freeKiB=20,ifIndex=1))+"\n" for i in range(9)))
            meta["measurements"][k]=dict(engine=mode,slowBytes=slow,sha256=sha256(capture.read_bytes()).hexdigest())
        (folder/"flow-report.json").write_text(json.dumps(meta))
    assert comparison(a,b)["comparable"]
    original = (b/"offload.jsonl").read_bytes()
    for invalid in (b"junk",original.replace(b'"rx": 0',b'"rx": -1'),(a/"offload.jsonl").read_bytes()):
        (b/"offload.jsonl").write_bytes(invalid)
        meta["measurements"]["offload"]["sha256"]=sha256(invalid).hexdigest()
        (b/"flow-report.json").write_text(json.dumps(meta))
        assert not comparison(a,b)["comparable"]
    (b/"offload.jsonl").write_bytes(original)
    meta["measurements"]["offload"]["sha256"]=sha256(original).hexdigest()
    (b/"flow-report.json").write_text(json.dumps(meta))
    assert comparison(a,b)["comparable"]
    (b/"offload.jsonl").write_text("changed")
    result=comparison(a,b)
    assert not result["comparable"] and result["second"]["excluded"]==["offload"]
    meta.pop("measurements")
    (b/"flow-report.json").write_text(json.dumps(meta))
    assert set(comparison(a,b)["second"]["excluded"])=={"plain","offload"}
print("PASS plain, software and hardware evidence, missing or changed capture excluded")

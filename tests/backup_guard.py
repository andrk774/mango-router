"""Offline negative checks for the optional forwarding rule."""
from runpy import run_path
from pathlib import Path

render = run_path(str(Path(__file__).resolve().parents[1]/"tools/backup_guard.py"))["render"]
v4 = {"ipv4":"192.168.12.41"}
safe = {"clients":[v4],"device":"wwan0"}
assert "ip6 saddr" not in render(safe)
assert "counter drop" in render(dict(safe,clients=[]))
for bad in (dict(safe,device="*"),dict(safe,device="eth;"),dict(safe,clients=[v4,v4]),
            dict(safe,clients=[{"ipv4":"::1"}]),dict(safe,clients=[{"ipv6":"::ffff:10.1.1.2"}]),
            dict(safe,clients=[{"ipv6":"2001:db8::3/64"}]),dict(safe,clients=[{"ipv6":"ff00::1"}])):
    try:
        render(bad)
    except ValueError:
        continue
    raise AssertionError(bad)
print("PASS backup guard address families, exact match and invalid input")

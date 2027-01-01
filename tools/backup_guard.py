"""Generate an optional fw4 forward guard. Never open a router connection."""
import argparse
from ipaddress import ip_address
from pathlib import Path
import json
import re


def render(data):
    device = data["device"]
    if not isinstance(device, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,14}", device):
        raise ValueError("Проверьте имя сетевого устройства резерва")
    clients = data["clients"]
    if not isinstance(clients, list) or len(clients)>256:
        raise ValueError("Нужен список до 256 клиентов")
    rows = []
    seen = set()
    for client in clients:
        if not isinstance(client, dict) or not client or set(client) - {"ipv4","ipv6"}:
            raise ValueError("Укажите точные адреса клиента")
        for key, value in sorted(client.items()):
            if not isinstance(value, str) or "%" in value:
                raise ValueError("Нужен адрес без зоны интерфейса")
            addr = ip_address(value)
            if (addr.version != int(key[-1]) or addr in seen or addr.is_multicast or
                    addr.is_loopback or addr.is_unspecified or addr.is_link_local or
                    getattr(addr,"ipv4_mapped",None)):
                raise ValueError("Неверный или повторный адрес")
            seen.add(addr)
            family = "ip" if addr.version == 4 else "ip6"
            rows.append(f'    oifname "{device}" {family} saddr {addr} counter return')
    rows += [f'    oifname "{device}" counter drop']
    return "\n".join(["chain mango_backup_guard {",
                      "    type filter hook forward priority -5; policy accept;",
                      *rows, "}", ""])


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("file", type=Path)
    print(render(json.loads(p.parse_args().file.read_text())), end="")

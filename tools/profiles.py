"""Compare two local AX3600 manifests and, optionally, actual image lengths."""

import argparse
from pathlib import Path
import re


def packages(path):
    result = {}
    for line in path.read_text().splitlines():
        name, sep, version = line.partition(" - ")
        if not sep or not version or name in result or not re.fullmatch("[A-Za-z0-9.+_-]+", name):
            raise ValueError("Проверьте формат манифеста OpenWrt")
        result[name] = version
    if not {"kernel", "ipq-wifi-xiaomi_ax3600"} <= result.keys():
        raise ValueError("Манифест не подтверждает профиль AX3600")
    return result


def compare(before, after):
    a, b = packages(before), packages(after)
    changes = [name for name in sorted(set(a) | set(b))
               if name.startswith(("kernel","ath","ipq-wifi-","kmod-ath","kmod-mac80211","kmod-cfg80211","hostapd","wpad","iw","wireless-regdb"))
               and a.get(name) != b.get(name)]
    lines = [f"{name} · {a.get(name,'—')} → {b.get(name,'—')}" for name in changes]
    if changes:
        lines += ["Повторить на AX3600", "Загрузка обоих радиомодулей и сохранение конфигурации",
                  "2,4 и 5 ГГц с эталонными устройствами и проверкой скорости",
                  "Занятость эфира, повторы, слушание DFS и возврат после перезагрузки",
                  "Изоляция гостя, отключение по таймеру и переподключение"]
    return lines or ["Изменений версий сетевых драйверов в манифестах не найдено"]


def saving(first, second):
    if not all(path.is_file() and path.stat().st_size for path in [first,second]):
        raise ValueError("Нужны оба непустых образа")
    return first.stat().st_size - second.stat().st_size


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("--images", type=Path, nargs=2, metavar=("FULL","LITE"))
    args=parser.parse_args()
    print(*compare(args.before,args.after),sep="\n")
    if args.images:
        print("Разность размеров файлов образов, байт (полный минус второй)", saving(*args.images))

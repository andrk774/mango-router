"""Portable read-only test inputs. No images, credentials, external source trees or local reports."""
from hashlib import sha256
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile
import argparse
import io

ROOT = Path(__file__).resolve().parents[1]
FILES = """
go.mod
web/api.js web/planner-core.js web/policies.js web/measurements.js
tools/app-calendar.cjs tools/backup_guard.py tools/observer.py
tests/app-calendar.cjs tests/backup_guard.py tests/measurements.cjs tests/observer.py
tests/arm64_profiles.cjs tests/arm64_init.sh tests/arm64_lab.py
tests/arm64_bench.sh tests/arm64_bench.py tests/arm64_guard.py
tests/arm64_observer.py tests/arm64_observer.sh tests/arm64_power.py tests/arm64_power.sh
tools/timetable/example.json
""".split()
README = """# Повтор измерений Mango Router

Распакуйте в пустой каталог. В нём выполните следующие команды с Python 3.12+ и Node.js 22+. Включены синтетические проверки без доступа к реальным устройствам.

```sh
sha256sum -c SHA256SUMS
node tests/measurements.cjs
node tests/app-calendar.cjs
python3 -B tests/backup_guard.py
python3 -B tests/observer.py
```

Дополнительные испытания выполняются на Linux x86_64 с Go из go.mod, OpenSSL, cpio, gzip, QEMU AArch64 и распакованным ImageBuilder для xiaomi_ax3600. Передайте в IB_DIR путь к каталогу ImageBuilder. Переменная IMAGE должна указывать на проверенный Full sysupgrade Mango Router с этой версией web/policies.js. Образ, системные пакеты и реальное оборудование не включены. Для виртуального ядра и модулей arm64_lab.py при отсутствии локального кэша использует сеть и проверяет дайджесты из исходников. Гостевые сценарии выполняются только внутри QEMU, не запускайте *.sh на хосте.

```sh
python3 -B tests/arm64_guard.py "$IMAGE"
python3 -B tests/arm64_observer.py "$IMAGE"
python3 -B tests/arm64_power.py "$IMAGE" --cycles 3
python3 -B tests/arm64_bench.py "$IMAGE" dual
```

Сверяйте контрольные запросы до и после изменения. Числа времени внутри виртуальной машины зависят от нагрузки хоста. Сохраните вывод проверок, хеши архива и использованного образа вместе с версиями инструментов.
"""


def kit(target):
    files = set(FILES)
    for folder in ("tools", "tools/timetable"):
        files.update(str(f.relative_to(ROOT)) for f in (ROOT / folder).glob("*.go"))
    memory = io.BytesIO()
    with ZipFile(memory,"w",compression=ZIP_DEFLATED) as archive:
        content = {"README.md": README.encode()}
        for f in sorted(files):
            source = ROOT / f
            if source.is_symlink() or not source.resolve().is_relative_to(ROOT):
                raise ValueError(f)
            content[f] = source.read_bytes()
        for name, data in content.items():
            archive.writestr(name, data)
        archive.writestr("SHA256SUMS", "".join(
            f"{sha256(data).hexdigest()}  {name}\n" for name, data in content.items()))
    with target.open("xb") as output:
        output.write(memory.getvalue())


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination",type=Path)
    kit(parser.parse_args().destination)

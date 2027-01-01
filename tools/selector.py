"""Create an offline model chooser next to the two router ZIPs."""

import json
import re
from hashlib import sha256
from pathlib import Path
from zipfile import ZipFile

OUT = Path(__file__).resolve().parents[1] / "out"
NAMES = ("Mango-Router-0.1.0-AX3600-Preview.zip", "Mango-Router-0.1.0-BE7000-Lab.zip")
IMAGE = "mango-router-0.1.0-ax3600-sysupgrade.bin"


def inspect(path):
    with ZipFile(path) as archive:
        members = archive.namelist()
        if len(set(members)) != len(members):
            raise ValueError("Duplicate archive member")
        lines = archive.read("SHA256SUMS").decode().splitlines()
        expected = {name: digest for digest, name in (x.split("  ", 1) for x in lines)}
        if len(expected) != len(lines) or set(expected) != set(members) - {
            "SHA256SUMS"
        }:
            raise ValueError("Incomplete manifest")
        if any(sha256(archive.read(k)).hexdigest() != v for k, v in expected.items()):
            raise ValueError("Archive content changed")
        ax = path.name == NAMES[0]
        files = {
            name for name in members if name.endswith(".bin") or name == "mango-be7000"
        }
        if files != ({IMAGE} if ax else {"mango-be7000"}):
            raise ValueError("Unexpected payload")
        if ax:
            meta = json.loads(archive.read("ax3600-metadata.json"))
            if (
                meta["supported_devices"] != ["xiaomi,ax3600"]
                or meta["version"]["board"] != "xiaomi_ax3600"
                or meta["version"]["version"] != "25.12.7"
                or "AX3600.md" not in members
                or "BE7000.md" in members
                or "ax3600.manifest" not in members
                or "<!-- Mango Router 0.1.0 Preview | xiaomi_ax3600 | OpenWrt 25.12.7 -->" not in archive.read("AX3600.md").decode().splitlines()
                or IMAGE not in archive.read("AX3600.md").decode()
                or meta.get("mango_bundle") != {
                    "version":"0.1.0 Preview", "board":"xiaomi_ax3600", "profile":"ax3600",
                    "image":expected[IMAGE], "guide":expected["AX3600.md"],
                    "manifest":expected["ax3600.manifest"]
                }
                or expected[IMAGE]
                not in archive.read("ax3600-verification.txt").decode()
            ):
                raise ValueError("Incompatible AX3600 package")
        elif (
            path.name != NAMES[1]
            or "BE7000.md" not in members
            or "AX3600.md" in members
        ):
            raise ValueError("Incompatible RC06 package")
        payload = IMAGE if ax else "mango-be7000"
        packages = {}
        if ax:
            for line in archive.read("ax3600.manifest").decode().splitlines():
                package, _, version = line.partition(" - ")
                if (
                    not re.fullmatch(r"[A-Za-z0-9_.+-]+", package)
                    or package in packages
                ):
                    raise ValueError("Invalid package name")
                packages[package] = version
            if not re.fullmatch(
                r"[0-9]+(?:[.][0-9]+){2}(?:[~+-][A-Za-z0-9_.+-]+)?",
                packages.get("kernel", ""),
            ):
                raise ValueError("Missing kernel version")
        return dict(
            kernel=packages.get("kernel", "").split("~")[0],
            packages=sorted(packages),
            name=path.name,
            size=archive.getinfo(payload).file_size,
            digest=expected[payload],
            file=payload,
            archive=sha256(path.read_bytes()).hexdigest(),
        )


def build(folder):
    items = [inspect(folder / name) for name in NAMES]
    page = """<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Выбор комплекта Mango Router</title><style>
body{max-width:42rem;margin:6vh auto;padding:1rem;font:17px/1.6 system-ui;color:#153730;background:#fafaf6;overflow-wrap:anywhere}
select,a{display:block;padding:.6rem;width:100%;font:inherit;box-sizing:border-box;margin:1rem 0}
a{background:#016650;color:white;border-radius:1rem}code{font-size:14px}
</style><h1>Mango Router</h1>Сверьте маркировку на корпусе, например Model R3600 или Model RC06. Серийный номер вводить не нужно. Физические испытания ещё не завершены.
<label>Модель и текущая система<select id="device">
<option value="">Выберите свой вариант</option><option value="0">AX3600 · R3600 · OpenWrt</option>
<option value="stock">AX3600 · штатная система</option><option value="1">BE7000 · RC06 · штатная система</option>
<option value="other">Другая или неизвестная</option></select></label>
<section id="choice" aria-live="polite"></section><script>
const items=DATA, box=document.querySelector("#choice"), device=document.querySelector("#device")
function render(){
 const i=device.value, item=items[i]
 if(!item){box.textContent=i==="stock"?"Остановитесь. Установка из штатной системы не поддерживается.":i?"Нет проверенного профиля.":"";return}
 box.innerHTML=(i==="0"?"Только для совместимого OpenWrt на R3600. В комплекте OpenWrt 25.12.7, профиль xiaomi_ax3600, ядро "+item.kernel+". Проверьте резервную копию и совместимость через sysupgrade -T.":"RC06 · ARM64. Только временная программа для чтения данных. Прочтите BE7000.md и выполните проверку совместимости до запуска.")+
 "<p>"+item.file+" · "+item.size+" байт</p>SHA-256 файла<br><code>"+item.digest+"</code><p>SHA-256 архива<br><code>"+item.archive+"</code></p><a download href='"+item.name+"'>"+item.name+"</a>"
 if(i==="0"){
    const label=document.createElement("label"), field=document.createElement("textarea"), report=document.createElement("p")
    field.maxLength=131072
    label.textContent="Установленные пакеты, по одному имени на строку или список в формате манифеста OpenWrt"
    field.id="installed"
    report.id="missing"
    field.oninput=()=>{
      const keys=new Set(item.packages), names=[...new Set(field.value.split(String.fromCharCode(10)).map(s=>s.trim().split(" ")[0]).filter(Boolean))]
      report.textContent=names.some(k=>!/^[A-Za-z0-9_.+-]+$/.test(k))?"Проверьте формат имён":names.length?"Отсутствуют в образе · "+(names.filter(k=>!keys.has(k)).join(", ")||"нет таких имён"):""
    }
    label.append(field)
    box.append(label,report)
 }
}
device.onchange=render;window.onpageshow=render;render()
</script></html>"""
    (folder / "choose.html").write_text(
        page.replace("DATA", json.dumps(items)), encoding="utf8"
    )


if __name__ == "__main__":
    build(OUT)

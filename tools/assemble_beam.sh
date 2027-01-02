#!/usr/bin/env bash
# Local RC06 assembly only. This script never connects to or updates a router.
set -euo pipefail
umask 077

fail() { printf 'Mango Router · %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || fail "Нужна команда $1"; }
verify() {
    local hash=$1 path=$2 actual
    [[ -f "$path" && ! -L "$path" ]] || fail "Нужен обычный файл $path"
    actual=$(sha256sum < "$path")
    [[ ${actual%% *} == "$hash" ]] || fail "SHA-256 не совпал у $path"
}
fetch() {
    local url=$1 path=$2 sum=$3 max=$4
    need curl
    printf 'Загрузка %s\n' "${path##*/}"
    curl -q --http1.1 --proto '=https' --proto-redir '=https' --fail --silent --show-error \
        --location --max-redirs 8 --connect-timeout 30 --max-time 600 --retry 2 --retry-all-errors \
        --max-filesize "$max" --output "$path" "$url"
    verify "$sum" "$path"
}

factory=0
if [[ $# == 1 && $1 == --factory ]]; then
    factory=1
elif [[ $# != 0 ]]; then
    fail "Допустим только необязательный аргумент --factory для исходной двухслотовой разметки RC06"
fi
[[ $(uname -sm) == "Linux x86_64" ]] || fail "Нужен Linux x86_64 или WSL 2 x64"
for cmd in python3 mktemp sha256sum realpath cmp grep; do need "$cmd"; done
python3 -c 'import sys; sys.exit(sys.version_info < (3, 10))' || fail "Нужен Python 3.10+"
ib='' base=''
if [[ -n ${IB_DIR:-} ]]; then ib=$(realpath -e -- "$IB_DIR"); fi
if [[ -n ${BEAM_BASE:-} ]]; then base=$(realpath -e -- "$BEAM_BASE"); fi
work=$(mktemp -d -- "$(realpath -e -- "${TMPDIR:-/tmp}")/mango-rc06.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
export TMPDIR="$work"
cd -- "$(dirname -- "$0")/.."
[[ ! -L out && ! -L out/beam-root ]] || fail "Не используйте ссылки для out и out/beam-root"
if [[ ! -d out/beam-root || -f beam/guard.go ]]; then
    [[ -f tools/build_beam.sh ]] || fail "Нет готового out/beam-root и полного набора для сборки"
    need go
    bash tools/build_beam.sh
fi
programs=(usr/sbin/mango-guard usr/libexec/rpcd/mango_guard etc/init.d/mango-guard
          etc/hotplug.d/iface/96-mango-guard etc/uci-defaults/99-mango-guard)
resources=(usr/share/rpcd/acl.d/mango-guard.json lib/upgrade/keep.d/mango-guard
           www/mango/{index.html,beam.js,beam.css,latin.woff2,cyrillic.woff2,icons.js,icon.svg,wifi-guard.js,Lucide.txt,Manrope.txt})
for path in "${programs[@]}" "${resources[@]}"; do
    [[ -s out/beam-root/$path && -f out/beam-root/$path ]] || fail "Отсутствует компонент Mango $path"
done
for path in "${programs[@]}"; do
    [[ -x out/beam-root/$path ]] || fail "Потерян режим исполнения $path. Распакуйте архив в Linux"
done
for path in "${resources[@]}"; do
    [[ ! -x out/beam-root/$path ]] || fail "Неверный режим $path. Распакуйте архив в Linux"
done

# Only the host tools and their runtime are needed from the pinned archive.
members=(bin/{fwtool,mksquashfs4,unsquashfs4,.fwtool.bin,.mksquashfs4.bin,.unsquashfs4.bin}
         lib/{runas.so,ld-linux-x86-64.so.2,libc.so.6,libm.so.6,libpthread.so.0,libgcc_s.so.1})
extra=()
if (( factory )); then extra=(bin/ubinize bin/.ubinize.bin); fi
if [[ -z $ib ]]; then
    need tar
    need zstd
    name=openwrt-imagebuilder-25.12.7-qualcommax-ipq807x.Linux-x86_64.tar.zst
    need curl
    origin="https://downloads.openwrt.org/releases/25.12.7/targets/qualcommax/ipq807x/$name"
    archive_sha=69fb366b8b8d21f458ce336c3a1c5f4483b676556a283d1b2c579096bce87133
    # The official mirror may reset a long HTTP/2 transfer. Short, bounded
    # requests use the same HTTPS origin and one final pinned archive digest.
    echo "Загрузка ImageBuilder по частям"
    if python3 - "$origin" "$work/$name" 107649933 <<'PY'
import concurrent.futures, pathlib, subprocess, sys
url, output, length = sys.argv[1:]
length = int(length)
block = 2 * 1024 * 1024
def get(start):
    size = min(block, length - start)
    part = pathlib.Path(output + "." + str(start))
    r = subprocess.run(["curl", "-q", "--proto", "=https", "--proto-redir", "=https",
        "--http1.1", "--location", "--max-redirs", "6", "--connect-timeout", "15",
        "--max-time", "95", "--retry", "2", "--retry-all-errors", "--fail", "--silent",
        "--max-filesize", str(size), "--range", f"{start}-{start+size-1}",
        "--output", str(part), "--write-out", "%{http_code}", url], capture_output=True)
    if r.returncode or r.stdout != b"206" or part.stat().st_size != size:
        raise SystemExit("Не удалось получить часть ImageBuilder")
    return part
with open(output, "xb") as out:
    out.write(get(0).read_bytes())
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        for i, part in enumerate(pool.map(get, range(block, length, block)), 2):
            out.write(part.read_bytes())
            part.unlink()
            if i % 10 == 0:
                print("Получено", out.tell(), "из", length, flush=True)
PY
    then
        verify "$archive_sha" "$work/$name"
    else
        echo "Повторная загрузка целого архива по HTTP/1.1"
        fetch "$origin" "$work/$name" "$archive_sha" 107649933
    fi
    ib=$work/imagebuilder
    mkdir -- "$ib"
    selected=()
    for member in "${members[@]}" "${extra[@]}"; do
        selected+=("${name%.tar.zst}/staging_dir/host/$member")
    done
    tar --zstd --no-same-owner -xf "$work/$name" -C "$ib" --strip-components=1 "${selected[@]}"
fi
tools="$ib/staging_dir/host/bin"
toolhash=$(cd "$ib/staging_dir/host" && sha256sum "${members[@]}" | sha256sum)
[[ ${toolhash%% *} == 6bd5b3a39497a5a07640cbb09ef947c00ec4e4fbfe833055aed4b935f3e965e9 ]] ||
    fail "Утилиты не совпадают с ImageBuilder 25.12.7"
if (( factory )); then
    ubihash=$(cd "$ib/staging_dir/host" && sha256sum "${extra[@]}" | sha256sum)
    [[ ${ubihash%% *} == 664d51aea5a0284bc83234144c0b48ee2d1360bf89e4723d9c5136c20d6e1f3e && -x $tools/ubinize ]] ||
        fail "Нужен оригинальный ubinize из ImageBuilder 25.12.7"
fi
for name in fwtool unsquashfs4 mksquashfs4; do
    [[ -x "$tools/$name" ]] || fail "В ImageBuilder нет $name"
done

release=https://github.com/timofey-maykov/be7000-openwrt/releases/download/v1.6.13
stem=openwrt-qualcommbe-ipq95xx-xiaomi_be7000
image=$stem-squashfs-sysupgrade.bin
image_sum=ab0881fd87c9bbd4c7bb266019a82f0555a68109fb8972eb8b82e706ef28565a
manifest_sum=132458f619912ddcef77f9e62ffd42f8bf1ee34a586a3a28c5f45be50fc9a6b0
checks_sum=195edef7ec98ccff05be53803ea882b7dfb327925e48dc9d4ff60c21ebad58af
if [[ -z $base ]]; then
    folder="$work"
    base="$folder/$image"
    fetch "$release/sha256sums.txt" "$folder/sha256sums.txt" "$checks_sum" 600
    fetch "$release/$stem.manifest" "$folder/$stem.manifest" "$manifest_sum" 7294
    fetch "$release/$image" "$base" "$image_sum" 28313861
else
    if [[ -d $base ]]; then base="$base/$image"; fi
    folder=$(dirname -- "$base")
    verify "$checks_sum" "$folder/sha256sums.txt"
    verify "$manifest_sum" "$folder/$stem.manifest"
    verify "$image_sum" "$base"
fi
grep -Fxq -- "$image_sum  $image" "$folder/sha256sums.txt" || fail "Нет образа в списке релиза"
grep -Fxq -- "$manifest_sum  $stem.manifest" "$folder/sha256sums.txt" || fail "Нет манифеста в списке релиза"

out=out/Mango-Router-BE7000-sysupgrade.bin
args=(--base "$base" --overlay out/beam-root --out "$out" --tools "$tools")
if (( factory )); then
    grep -Fxq -- "bcdb05c2febb38919898be61791382e26a88343de82b42d2a128dc3bc74625ff  $stem-squashfs-factory.ubi" "$folder/sha256sums.txt" ||
        fail "Нет контрольной суммы заводской разметки Beam WRT"
    args+=(--factory)
fi
printf 'Сборка локального образа Mango Router для BE7000 RC06\n'
python3 tools/beam_image.py "${args[@]}" > "$work/build.json"
printf 'Повторная проверка образа\n'
python3 tools/beam_image.py "${args[@]}" --verify-only > "$work/verify.json"
cmp -s "$work/build.json" "$work/verify.json" || fail "Отчёты сборки и проверки различаются"
printf 'Проверено. Лабораторный sysupgrade без подписи, не для заводской прошивки.\n'
sha256sum "$out"
printf 'Состав и контрольные суммы в %s\n' "${out%.bin}.json"
if (( factory )); then
    ubi=out/Mango-Router-BE7000-squashfs-factory.ubi
    echo "Отдельный UBI для исходной двухслотовой разметки RC06. Только лабораторная проверка."
    echo "Нет подписи Xiaomi. Не загружайте этот файл в заводское меню обновления."
    sha256sum "$ubi"
    echo "Отчёт: ${ubi%.ubi}.json"
fi

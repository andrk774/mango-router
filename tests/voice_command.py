"""Offline Linux accessibility check. Only local demo files and synthetic PCM are used."""

import argparse
import ctypes as c
import json
import os
import shutil
import subprocess
import sys
from importlib.metadata import version
from pathlib import Path
from tempfile import TemporaryDirectory

from accessibility import command, page_for
from linux_reader import invoke
from playwright.sync_api import expect, sync_playwright

# Small offline command grammar. Include competing actions, negation and unknown words.
GRAMMAR = [
    "проверить подключение",
    "проверить баланс",
    "проверить",
    "открыть настройки",
    "отменить",
    "не проверять подключение",
    "проверить подключение отменить",
    "[unk]",
]


def samples(lines):
    import espeakng_loader as loader

    lib = loader.load_library()
    lib.espeak_Initialize.argtypes = [c.c_int, c.c_int, c.c_char_p, c.c_int]
    lib.espeak_Synth.argtypes = [
        c.c_char_p,
        c.c_size_t,
        c.c_uint,
        c.c_int,
        c.c_uint,
        c.c_uint,
        c.c_void_p,
        c.c_void_p,
    ]
    # AUDIO_OUTPUT_SYNCHRONOUS returns PCM through the callback, without playback.
    rate = lib.espeak_Initialize(
        2, 0, os.fsencode(Path(loader.get_data_path()).parent), 0
    )
    assert rate > 0
    pcm = bytearray()

    @c.CFUNCTYPE(c.c_int, c.POINTER(c.c_short), c.c_int, c.c_void_p)
    def collect(data, n, _events):
        if data and n:
            pcm.extend(c.string_at(data, n * 2))
        return 0

    try:
        lib.espeak_SetSynthCallback(collect)
        assert lib.espeak_SetVoiceByName(b"ru") == 0
        assert lib.espeak_SetParameter(1, 145, 0) == 0
        result = []
        for line in lines:
            pcm.clear()
            raw = line.encode()
            assert lib.espeak_Synth(raw, len(raw) + 1, 0, 1, 0, 1, None, None) == 0
            assert len(pcm) >= rate and max(memoryview(pcm).cast("h")) > 100
            result.append(bytes(pcm))
        return rate, result
    finally:
        lib.espeak_Terminate()


def recognize(model, rate, data):
    from vosk import KaldiRecognizer

    recognizer = KaldiRecognizer(model, rate, json.dumps(GRAMMAR, ensure_ascii=False))
    recognizer.SetWords(True)
    parts = []
    for start in range(0, len(data), 4000):
        if recognizer.AcceptWaveform(data[start : start + 4000]):
            parts.append(json.loads(recognizer.Result()))
    parts.append(json.loads(recognizer.FinalResult()))
    return [part for part in parts if part.get("text")]


def permitted(parts):
    if len(parts) != 1 or parts[0]["text"] != command.casefold():
        return False
    words = parts[0].get("result", [])
    return [w["word"] for w in words] == command.casefold().split() and all(
        w["conf"] >= 0.85 for w in words
    )


def check(page, model):
    page.get_by_role("button", name="Интернет", exact=True).press("Enter")
    button = page.get_by_role("button", name=command, exact=True)
    expect(button).to_have_count(1)

    def apply(pcm):
        parts = recognize(model, rate, pcm)
        text = " / ".join(part["text"] for part in parts) or "∅"
        if not permitted(parts):
            print(f"REJECT {text}", flush=True)
            return False
        # A restricted grammar sometimes drops words. Reject sound outside the
        # recognized interval as well as extra transcripts, even after a long pause.
        words = parts[0]["result"]
        before = max(0, int(rate * (words[0]["start"] - 0.2)))
        after = int(rate * (words[-1]["end"] + 0.2))
        samples16 = memoryview(pcm).cast("h")
        if any(
            max(map(abs, chunk), default=0) > 250
            for chunk in (samples16[:before], samples16[after:])
        ):
            print(f"REJECT extra audio around «{text}»", flush=True)
            return False
        label = text.capitalize()
        if page.get_by_role("button", name=label, exact=True).count() != 1:
            print(f"REJECT ambiguous target «{label}»", flush=True)
            return False
        print(f"ACCEPT «{label}»", flush=True)
        invoke(page, label)
        return True

    rate, data = samples(
        [
            "Открыть настройки",
            "Проверить баланс",
            "Проверить",
            "Не проверять подключение",
            "Проверить подключение отменить",
            "Проверить подключение ещё раз",
            "Проверить подключение",
        ]
    )
    print(f"eSpeak NG ru · {rate} Hz · signed 16-bit mono PCM · Vosk command grammar")
    silence = bytes(rate * 2)
    valid = data.pop()
    for sound in [silence, *data, valid + silence + data[0]]:
        assert not apply(sound)
        assert page.evaluate("probes") == []
    # The same correctly spoken label must not select one of two buttons.
    button.evaluate("""el=>{
        const dup=document.createElement("button")
        dup.id="otherTarget"
        dup.textContent=el.getAttribute("aria-label")||el.innerText
        document.body.append(dup)
    }""")
    expect(button).to_have_count(2)
    assert not apply(valid)
    assert page.evaluate("probes") == []
    page.locator("#otherTarget").evaluate("el=>el.remove()")
    assert apply(valid)
    expect(page.locator("#probeResult")).to_contain_text("Не запрашивался")
    assert page.evaluate("probes") == [{"consent": False}]
    print("PASS voice → unique AT-SPI action → one demo probe, no balance")


def run(path):
    from vosk import Model, SetLogLevel

    SetLogLevel(-1)
    model = Model(path)
    print(
        f"espeakng-loader {version('espeakng-loader')} · Vosk {version('vosk')} · {Path(path).name}"
    )
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=shutil.which("chromium"),
            headless=True,
            args=[
                "--force-renderer-accessibility=complete",
                "--disable-background-networking",
            ],
        )
        try:
            print(
                f"Chromium {browser.version} · Playwright {version('playwright')} · Linux AT-SPI"
            )
            page, errors = page_for(browser)
            check(page, model)
            assert not errors, errors
        finally:
            browser.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path)
    args = parser.parse_args()
    model = args.model.resolve()
    if not (model / "am/final.mdl").is_file():
        parser.error("Provide the unpacked vosk-model-small-ru-0.22 directory")
    with TemporaryDirectory() as tmp:
        env = os.environ.copy()
        for key in (
            "AT_SPI_BUS_ADDRESS",
            "DBUS_SESSION_BUS_ADDRESS",
            "DISPLAY",
            "WAYLAND_DISPLAY",
        ):
            env.pop(key, None)
        env.update(
            XDG_RUNTIME_DIR=tmp,
            XDG_CACHE_HOME=tmp,
            ACCESSIBILITY_ENABLED="1",
            NO_AT_BRIDGE="0",
        )
        subprocess.run(
            [
                "dbus-run-session",
                "--",
                sys.executable,
                "-B",
                "-c",
                "import sys, voice_command; voice_command.run(sys.argv[1])",
                str(model),
            ],
            cwd=Path(__file__).resolve().parent,
            env=env,
            check=True,
        )


if not __debug__:
    raise SystemExit("Tests require Python assertions")
if __name__ == "__main__":
    main()

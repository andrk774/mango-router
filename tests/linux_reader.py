"""Real Linux AT-SPI button action and offline PCM synthesis for accessibility.py.

Run through the isolated D-Bus launcher only. No desktop keyboard events,
audio devices or speech-recognition services are used.
"""

import ctypes as c
import os
import re
import secrets
import wave
from pathlib import Path

I = c.c_int
P = c.c_void_p


def invoke(page, command):
    lib = c.CDLL("libatspi.so.0")

    def fn(name, result, *args):
        f = getattr(lib, "atspi_" + name)
        f.argtypes = args
        f.restype = result
        return f

    # Match the document using a unique temporary title, never the app or URL alone.
    token = "Mango accessible target " + secrets.token_hex(12)
    page.evaluate("t=>document.title=t", token)
    get = fn("accessible_get_child_at_index", P, P, I, P)
    length = fn("accessible_get_child_count", I, P, P)
    name = fn("accessible_get_name", c.c_char_p, P, P)
    role = fn("accessible_get_role_name", c.c_char_p, P, P)
    action = fn("accessible_get_action_iface", P, P)
    do = fn("action_do_action", I, P, I, P)
    count = fn("action_get_n_actions", I, P, P)
    label = fn("action_get_action_name", c.c_char_p, P, I, P)

    def visit(obj, matched=False, depth=0):
        if not obj or depth > 40:
            return
        title = (name(obj, None) or b"").decode()
        if title == token and role(obj, None) == b"document web":
            matched = True
        if matched and title == command and role(obj, None) == b"button":
            yield obj
        for j in range(length(obj, None)):
            yield from visit(get(obj, j, None), matched, depth + 1)

    assert fn("init", I)() == 0
    desktop = fn("get_desktop", P, I)(0)
    for _ in range(4):
        page.wait_for_timeout(200)
        matches = list(visit(desktop))
        if matches:
            break
    assert len(matches) == 1, ("AT-SPI name must be unique", matches)
    control = action(matches[0])
    assert control
    commands = [label(control, k, None) for k in range(count(control, None))]
    targets = [i for i, label in enumerate(commands) if label in (b"click", b"press")]
    assert len(targets) == 1, commands
    assert do(control, targets[0], None) == 1
    print("PASS AT-SPI DoAction on", command, flush=True)


# Layout from espeak-ng/speak_lib.h; type=1 marks synchronized word events.
class Id(c.Union):
    _fields_ = [("number", I), ("name", P), ("string", c.c_char * 8)]


class Event(c.Structure):
    _fields_ = [
        ("type", I),
        ("uid", c.c_uint),
        ("pos", I),
        ("length", I),
        ("when", I),
        ("sample", I),
        ("user_data", P),
        ("id", Id),
    ]


def synthesize(text):
    import espeakng_loader as loader

    lib = loader.load_library()
    path = Path(loader.get_data_path()).parent
    rate = lib.espeak_Initialize(2, 0, os.fsencode(path), 0)  # synchronous
    assert rate > 0 and lib.espeak_SetVoiceByName(b"ru") == 0
    pcm = bytearray()
    words = {}

    @c.CFUNCTYPE(I, c.POINTER(c.c_short), I, c.POINTER(Event))
    def collect(wav, n, events):
        if wav and n:
            pcm.extend(c.string_at(wav, n * 2))
        ix = 0
        while events[ix].type:
            event = events[ix]
            if event.type == 1:
                words[event.pos - 1] = event.sample
            ix += 1
        return 0

    lib.espeak_SetSynthCallback(collect)
    s = text.encode()
    lib.espeak_Synth.argtypes = [
        c.c_char_p,
        c.c_size_t,
        c.c_uint,
        I,
        c.c_uint,
        c.c_uint,
        P,
        P,
    ]
    assert lib.espeak_Synth(s, len(s) + 1, 0, 1, 0, 1, None, None) == 0
    lib.espeak_Terminate()
    # Check the waveform in each octet AND each intervening spoken "точка".
    events = [words[m.start()] for m in re.finditer(r"\d+|точка", text)]
    assert len(events) == 14
    audio = memoryview(pcm).cast("h")
    for a, b in zip(events, events[1:] + [len(audio)], strict=True):
        assert b - a > rate * 0.05 and max(map(abs, audio[a:b])) > 50, (a, b)
    if filename := os.getenv("MANGO_READ_WAV"):
        with wave.open(filename, "wb") as f:
            f.setparams((1, 2, rate, 0, "NONE", "not compressed"))
            f.writeframes(pcm)
    print(
        f"PASS Russian eSpeak NG · {rate} Hz · {len(audio) / rate:.2f} s · 8 octets and 6 spoken separators",
        flush=True,
    )

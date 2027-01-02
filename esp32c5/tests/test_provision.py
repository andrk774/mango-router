import io
from pathlib import Path
import sys
import unittest
from contextlib import redirect_stdout

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from provision import exchange, payload


class USB:
    def __init__(self, *answers):
        self.sent = []
        self.answers = iter(answers)

    def write(self, block):
        self.sent.append(block)

    def readline(self, size):
        return next(self.answers)


class ProvisionTests(unittest.TestCase):
    def setUp(self):
        self.values = ["Дом 5", "safe sample", "192.168.1.1", "guard1", bytes(range(32)).hex()]

    def test_setup(self):
        frame = payload(*self.values)
        self.assertEqual(frame.decode().splitlines(), self.values)
        port = USB(b"MANGO_GUARD_C5_V1", b"MANGO_READY", b"MANGO_OK")
        log = io.StringIO()
        with redirect_stdout(log):
            exchange(port, "setup", frame)
        self.assertEqual(log.getvalue(), "")
        self.assertEqual(port.sent, [b"\nMANGO?\n", b"CONFIG\n", frame])

    def test_error_before_sensitive_data(self):
        for first in ([b"MANGO_ERROR"], [b"MANGO_GUARD_C5_V1", b"MANGO_TIMEOUT"]):
            port = USB(*first)
            with self.assertRaises(ValueError):
                exchange(port, "setup", payload(*self.values))
            self.assertNotIn(payload(*self.values), port.sent)

    def test_reject_fields(self):
        for i, value in ((0, "о"*17), (0, "a\nb"), (1, "short"), (1, "p"*64), (2, "8.8.8.8"),
                         (2, "192.168.1.1/x"), (3, "guard\""), (4, "0"*63), (4, "G"*64)):
            fields = self.values.copy()
            fields[i] = value
            with self.assertRaises(ValueError):
                payload(*fields)

    def test_status(self):
        port = USB(b"MANGO_GUARD_C5_V1", b"ignored", b"up=30 drops=1 result=offline", b"MANGO_END")
        out = io.StringIO()
        with redirect_stdout(out):
            exchange(port, "status")
        self.assertEqual(out.getvalue(), "up=30 drops=1 result=offline\n")

    def test_erase(self):
        port = USB(b"MANGO_GUARD_C5_V1", b"MANGO_READY", b"MANGO_OK")
        exchange(port, "erase")
        self.assertEqual(port.sent, [b"\nMANGO?\n", b"ERASE\n", b"CONFIRM_ERASE\n"])


if __name__ == "__main__":
    unittest.main()

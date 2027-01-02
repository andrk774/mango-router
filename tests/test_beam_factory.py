"""Exercise the fixed RC06 UBI reader on small synthetic volumes, without a device."""
import hashlib
from pathlib import Path
import struct
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import beam_factory as ubi


class FactoryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.kernel = b"fit" * 900
        cls.root = b"hsqs" + b"\x89" * ubi.LEB
        cls.seq = 177
        # Simulate exactly two layout blocks, one kernel LEB and two root LEBs.
        header = ubi.with_crc(struct.pack(">4sB3xQIII32x", b"UBI#", 1, 0, 2048, 4096, cls.seq))
        table = ubi.table((1, 2, 9))
        result = b""
        for vol, index, payload in ((ubi.LAYOUT, 0, table), (ubi.LAYOUT, 1, table),
                                    (0, 0, cls.kernel), (1, 0, cls.root[:ubi.LEB]),
                                    (1, 1, cls.root[ubi.LEB:])):
            vid = ubi.with_crc(struct.pack(">4sBBBBII44x", b"UBI!", 1, 1, 0,
                                           5 if vol == ubi.LAYOUT else 0, vol, index))
            result += header.ljust(2048, b"\xff") + vid.ljust(2048, b"\xff") + payload.ljust(ubi.LEB, b"\xff")
        cls.image = result

    def check(self, image):
        return ubi.verify(image, self.kernel, self.root, self.seq)

    def test_original_geometry(self):
        self.assertEqual(self.check(self.image), {"kernel": 1, "ubi_rootfs": 2, "rootfs_data": 9})
        self.assertEqual((ubi.PEB, ubi.LEB), (131072, 126976))
        self.assertEqual(ubi.blocks(5195240), 41)
        self.assertEqual(ubi.blocks(25423872), 201)
        self.assertEqual(ubi.blocks(23109632), 182)

    def test_tables_and_autoresize(self):
        records = ubi.table((41, 182, 9))
        self.assertEqual(records[16:22], b"kernel")
        self.assertEqual(records[188:198], b"ubi_rootfs")
        self.assertEqual(records[360:371], b"rootfs_data")
        self.assertEqual([records[i*172+144] for i in range(3)], [0, 0, 1])
        # Published Beam 1.6.13 Slim factory table record CRCs.
        self.assertEqual([records[168+i*172:172+i*172].hex() for i in range(4)],
                         ["5adba291", "99edb39b", "2913d43c", "f116c36b"])

    def test_header_data_or_padding_modified(self):
        for i in range(5):
            for offset in (0, 20, 60, 2047, 2048, 2060, 2108, 4096, 4440, ubi.PEB - 1):
                with self.subTest(block=i, offset=offset), self.assertRaises(ValueError):
                    buf = bytearray(self.image)
                    buf[i * ubi.PEB + offset] ^= 1
                    self.check(buf)

    def test_wrong_length_or_order(self):
        n = ubi.PEB
        for b in (self.image[:-1], self.image + bytes(n), self.image[n:2*n] + self.image[:n] + self.image[2*n:]):
            with self.assertRaises(ValueError):
                self.check(b)

    def test_different_input(self):
        for kernel, root, seq in ((b"x", self.root, self.seq), (self.kernel, b"new", self.seq),
                                  (self.kernel, self.root, self.seq + 1)):
            with self.assertRaises(ValueError):
                ubi.verify(self.image, kernel, root, seq)

    def test_disallow_wrong_kernel(self):
        with patch.object(ubi, "pack") as pack, self.assertRaisesRegex(ValueError, "kernel"):
            ubi.build(None, None, self.kernel, b"", self.root, None, False)
        pack.assert_not_called()

    def test_reference_mismatch_leaves_target_untouched(self):
        with TemporaryDirectory() as temp:
            dest = Path(temp) / "Mango-Router-BE7000-squashfs-factory.ubi"
            dest.write_bytes(b"keep")
            with patch.object(ubi, "KERNEL_DIGEST", hashlib.sha256(self.kernel).hexdigest()), \
                    patch.object(ubi, "pack", return_value=b"wrong base"), \
                    self.assertRaisesRegex(ValueError, "reference mismatch"):
                ubi.build(None, Path(temp), self.kernel, b"original", self.root, dest, False)
            self.assertEqual(dest.read_bytes(), b"keep")


if __name__ == "__main__":
    unittest.main()

"""Offline unit tests. No router, network, firmware or root access required."""
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import beam_image as beam


FIXTURE = (b"/ D 10 755 0 0\nwww D 11 755 0 0\nwww/original R 12 644 0 0 4 0 0\n"
           b"dev/console C 2 600 0 0 5 1\nwww/link S 3 777 0 0 /somewhere\n"
           + beam.START + b"data")


class BeamImageTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.folder = self.root / "www/mango"
        self.folder.mkdir(parents=True)

    def test_new_files_and_reproducible_permissions(self):
        for name, mode in (("first", 0o600), ("other", 0o710)):
            p = self.folder / name
            p.write_bytes(name.encode())
            p.chmod(mode)
        files = beam.read_overlay(self.root)
        a = beam.extend(FIXTURE, files, 100)
        self.assertEqual(a, beam.extend(FIXTURE, dict(reversed(list(files.items()))), 100))
        _, _, before = beam.pseudo(FIXTURE)
        _, _, after = beam.pseudo(a)
        self.assertEqual(before, {k: after[k] for k in before})
        self.assertEqual(after["www/mango"], ("D", "100", "755", "0", "0"))
        self.assertEqual(after["www/mango/first"][2], "644")
        self.assertEqual(after["www/mango/other"][2], "755")
        self.assertEqual(after["www/mango/other"][6], beam.digest(b"other"))

    def test_guard_is_limited_to_mango_paths(self):
        paths = {"usr/sbin/mango-guard", "lib/upgrade/keep.d/mango-guard",
                 "etc/hotplug.d/iface/96-mango-guard", "etc/uci-defaults/99-mango-guard",
                 "usr/libexec/rpcd/mango_guard", "usr/share/rpcd/acl.d/mango-guard.json"}
        for name in paths:
            p = self.root / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text("fixture")
        self.assertEqual(set(beam.read_overlay(self.root)), paths)
        for name in ("usr/sbin/other", "lib/upgrade/platform.sh", "lib/upgrade/keep.d/other",
                     "etc/hotplug.d/iface/96-other"):
            self.assertIsNone(beam.SCOPE.fullmatch(name))

    def test_no_base_collision_or_link_traversal(self):
        for name in ("www/original", "www/link/new", "www/original/new"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                beam.extend(FIXTURE, {name: ("644", b"new")}, 100)

    def test_symlink_in_overlay_fails(self):
        (self.folder / "link").symlink_to(self.root)
        with self.assertRaises(ValueError):
            beam.read_overlay(self.root)

    def test_bad_names_or_outside_app(self):
        for path in ("www/mango/bad\nname", "www/mango/.hidden", "etc/forbidden", "boot/config"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                p = self.root / path
                p.parent.mkdir(exist_ok=True, parents=True)
                p.touch()
                try:
                    beam.read_overlay(self.root)
                finally:
                    p.unlink()

    def test_empty_overlay_and_special_mode_fail(self):
        with self.assertRaises(ValueError):
            beam.read_overlay(self.root)
        p = self.folder / "binary"
        p.touch()
        p.chmod(0o4755)
        with self.assertRaises(ValueError):
            beam.read_overlay(self.root)

    def test_reject_malformed_pseudo_and_command_definitions(self):
        for data in [FIXTURE[:-1], FIXTURE.replace(b" R ", b" F "),
                     FIXTURE.replace(b"www/link", b"www/original"), b"invalid"]:
            with self.assertRaises(ValueError):
                beam.pseudo(data)

    def test_partial_package_inventory_fails(self):
        with self.assertRaises(ValueError):
            beam.packages("P:test\nV:1\nL:MIT\n")


if __name__ == "__main__":
    unittest.main()

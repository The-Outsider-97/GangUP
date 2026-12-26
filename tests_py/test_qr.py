"""The QR code of the joining address: its structure, one fixed code, and a round trip through a real reader where one is installed."""
from __future__ import annotations

import hashlib
import importlib.util
import unittest

from slai import qr

ADDRESS = "http://192.168.1.20:8773/"


class QrTests(unittest.TestCase):
    def test_shape_and_finder_patterns(self) -> None:
        for length in (1, 25, 60, 120, 213):
            rows = qr.matrix("a" * length)
            n = len(rows)
            self.assertEqual((n - 17) % 4, 0)
            self.assertTrue(all(len(r) == n and set(r) <= {"0", "1"} for r in rows))
            finder = ["1111111", "1000001", "1011101", "1011101", "1011101", "1000001", "1111111"]
            for top, left in ((0, 0), (0, n - 7), (n - 7, 0)):
                self.assertEqual([r[left:left + 7] for r in rows[top:top + 7]], finder)

    def test_the_code_of_an_address_does_not_change(self) -> None:
        """The reader test below read this very code; the digest protects it where no reader is installed."""
        self.assertEqual(hashlib.sha256("".join(qr.matrix(ADDRESS)).encode()).hexdigest(), "4c27c9abeff449d8553f1a36fa22aab4ec84cc0d3b1922fb9180c61d389716e0")

    def test_too_long_is_refused(self) -> None:
        with self.assertRaises(ValueError):
            qr.matrix("a" * 214)

    @unittest.skipUnless(importlib.util.find_spec("cv2"), "OpenCV (a real QR reader) is not installed")
    def test_a_real_reader_reads_it(self) -> None:
        import cv2
        import numpy as np
        for text in (ADDRESS, "http://192.168.100.200:65535/", "http://10.0.0.7:65535/", "x" * 100):
            modules = np.array([[255 * (c == "0") for c in row] for row in qr.matrix(text)], dtype=np.uint8)
            image = np.kron(np.pad(modules, 4, constant_values=255), np.ones((8, 8), dtype=np.uint8))
            self.assertEqual(cv2.QRCodeDetector().detectAndDecode(image)[0], text)


if __name__ == "__main__":
    unittest.main()

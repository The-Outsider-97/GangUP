"""slai/ws.py over real connections: the handshake, frames of every size, split and hostile ones, and what happens with a slow reader."""
import socket
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from slai import ws

from .wsclient import Client


class Echo(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):  # noqa: N802
        try:
            link = ws.upgrade(self, max_message=70000, silence=self.server.silence)
        except ws.Refused:
            self.send_error(400)
            return
        self.server.links.append(link)
        while (text := link.receive()) is not None:
            if text == "bye":
                link.send("last word")
                link.close(ws.NORMAL)
            elif text != "quiet":
                link.send(text)
        self.server.codes.append(link.code)


class WsTests(unittest.TestCase):
    def setUp(self):
        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), Echo)
        self.srv.daemon_threads = True
        self.srv.links, self.srv.codes, self.srv.silence = [], [], None
        threading.Thread(target=self.srv.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        self.port = self.srv.server_address[1]
        self.clients = []

    def tearDown(self):
        for c in self.clients:
            c.close()
        self.srv.shutdown()
        self.srv.server_close()

    def client(self, **kw):
        c = Client(self.port, "/", **kw)
        self.clients.append(c)
        return c

    def test_the_example_of_the_standard(self):
        self.assertEqual(ws.accept_key("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=")
        self.assertEqual(ws.unmask(bytes([0x7F, 0x9F, 0x4D, 0x51, 0x58]), bytes([0x37, 0xFA, 0x21, 0x3D])), b"Hello")

    def test_handshake(self):
        c = self.client(headers={"Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ=="})
        self.assertEqual(c.status, 101)
        self.assertIn("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", c.head)
        self.assertNotIn("Extensions", c.head)
        for bad in ({"Sec-WebSocket-Version": "8"}, {"Sec-WebSocket-Key": "short"}, {"Sec-WebSocket-Key": None}, {"Connection": "keep-alive"}, {"Upgrade": "h2c"}):
            self.assertEqual(self.client(headers=bad).status, 400, bad)

    def test_every_length_form_and_characters(self):
        c = self.client()
        for text in ("", "a", "x" * 125, "y" * 126, "ä€😀" * 50, "z" * 65535, "w" * 65536):
            c.text(text)
            self.assertEqual(c.message(), text)

    def test_split_messages_with_a_ping_in_between(self):
        c = self.client()
        c.frame(1, "hé".encode()[:2], fin=False)                       # split inside a character
        c.frame(9, b"are you there")
        c.frame(0, "hé".encode()[2:] + b"llo")
        self.assertEqual(c.next(), (10, b"are you there"))
        self.assertEqual(c.message(), "héllo")

    def test_what_breaks_the_rules_ends_the_connection(self):
        cases = [(ws.PROTOCOL_ERROR, lambda c: c.frame(1, b"x", mask=False)), (ws.PROTOCOL_ERROR, lambda c: c.frame(1, b"x", rsv=0x40)), (ws.PROTOCOL_ERROR, lambda c: c.frame(0, b"x")),
                 (ws.PROTOCOL_ERROR, lambda c: c.frame(9, b"x" * 126)), (ws.PROTOCOL_ERROR, lambda c: c.frame(9, b"x", fin=False)), (ws.PROTOCOL_ERROR, lambda c: c.frame(3, b"x")), (ws.UNSUPPORTED, lambda c: c.frame(2, b"x")),
                 (ws.BAD_DATA, lambda c: c.frame(1, b"\xff\xfe")), (ws.TOO_BIG, lambda c: c.frame(1, b"", length=70001)), (ws.TOO_BIG, lambda c: c.frame(1, b"", length=2 ** 62)),
                 (ws.TOO_BIG, lambda c: (c.frame(1, b"x" * 40000, fin=False), c.frame(0, b"x" * 40000))), (ws.POLICY, lambda c: [c.frame(1 if i == 0 else 0, b"", fin=False) for i in range(70)])]
        for code, act in cases:
            c = self.client()
            try:
                act(c)
            except OSError:                                           # it may hang up while we are still talking
                pass
            self.assertIsNone(c.message())
            self.assertEqual(c.closed, code)

    def test_closing_from_either_side(self):
        c = self.client()
        c.text("bye")
        self.assertEqual(c.message(), "last word")
        self.assertIsNone(c.message())
        self.assertEqual(c.closed, 1000)
        d = self.client()
        d.frame(8, b"\x03\xe9")
        self.assertIsNone(d.message())
        self.assertEqual(d.closed, 1000)

    def test_silence_counts_as_gone(self):
        self.srv.silence = 0.3
        c = self.client()
        c.text("a")
        self.assertEqual(c.message(), "a")
        t = time.monotonic()
        self.assertIsNone(c.message())
        self.assertLess(time.monotonic() - t, 1.5)
        for _ in range(100):                                          # the server notes it a moment after it has hung up
            if self.srv.codes:
                break
            time.sleep(0.02)
        self.assertEqual(self.srv.codes, [1006])

    def test_of_the_latest_only_the_newest_waits_and_nothing_old_is_queued(self):
        c = self.client()
        c.text("quiet")
        while not self.srv.links:
            time.sleep(0.01)
        link = self.srv.links[0]
        for i in range(1, 7):
            link.send_latest(str(i))
            self.assertEqual(c.message(), str(i))
        for i in range(7, 500):
            link.send_latest(str(i))                                  # six are on their way and nobody has said that they came
        link.send("must")                                             # what has to arrive does not wait behind them
        self.assertEqual(c.message(), "must")
        link.acknowledge(99999)                                       # more than was ever sent: ignored
        c.sock.settimeout(0.2)
        with self.assertRaises((TimeoutError, socket.timeout)):
            c.next()
        c.sock.settimeout(5)
        link.acknowledge(3)
        self.assertEqual(c.message(), "499")
        self.assertEqual(link.dropped, 492)

    def test_a_reader_that_never_reads_is_dropped_without_holding_up_the_sender(self):
        self.client()
        while not self.srv.links:
            time.sleep(0.01)
        link = self.srv.links[0]
        t = time.monotonic()
        for _ in range(3000):
            link.send("x" * 60000)
        self.assertLess(time.monotonic() - t, 3)
        self.assertTrue(link._closing is not None or link.closed)


if __name__ == "__main__":
    unittest.main()

"""WebSocket connections (RFC 6455, server side) with nothing but the standard library.

``upgrade`` turns a request of ``http.server`` into a ``WebSocket``. Reading happens on the request's own thread; writing on a second one, so whoever sends never waits
for a slow device. There are two ways to send:

* ``send``: must arrive, in order. A device that does not take them is disconnected, not waited for.
* ``send_latest``: only the newest counts (the picture of a running match). A newer one replaces one that has not left yet, and no more than ``window`` of them are
  on their way without an ``acknowledge``: so a slow network shows fewer pictures, never old ones.

Only text messages are accepted. Extensions (compression) are never offered. Every length is checked before the bytes are read.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import socket
import struct
import threading
import time
from collections import deque
from http.server import BaseHTTPRequestHandler
from typing import Any

GUID = b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
TEXT, BINARY, CLOSE, PING, PONG, CONTINUATION = 0x1, 0x2, 0x8, 0x9, 0xA, 0x0
NORMAL, GOING_AWAY, PROTOCOL_ERROR, UNSUPPORTED, BAD_DATA, POLICY, TOO_BIG = 1000, 1001, 1002, 1003, 1007, 1008, 1009
QUEUE_MAX = 512                                                       # messages that must arrive and have not left: beyond this the device is gone or hopelessly slow


class Refused(Exception):
    """The request is no valid WebSocket handshake."""


class _Fault(Exception):
    def __init__(self, code: int, why: str) -> None:
        super().__init__(why)
        self.code = code


def accept_key(key: str) -> str:
    return base64.b64encode(hashlib.sha1(key.encode("ascii") + GUID).digest()).decode("ascii")


def unmask(data: bytes, mask: bytes) -> bytes:
    n = len(data)
    if not n:
        return data
    long_mask = (mask * (n // 4 + 1))[:n]
    return (int.from_bytes(data, "big") ^ int.from_bytes(long_mask, "big")).to_bytes(n, "big")


def frame(opcode: int, payload: bytes) -> bytes:
    n = len(payload)
    head = struct.pack("!BB", 0x80 | opcode, n) if n < 126 else struct.pack("!BBH", 0x80 | opcode, 126, n) if n < 65536 else struct.pack("!BBQ", 0x80 | opcode, 127, n)
    return head + payload


def is_upgrade(request: BaseHTTPRequestHandler) -> bool:
    return request.headers.get("Upgrade", "").strip().lower() == "websocket"


def upgrade(request: BaseHTTPRequestHandler, **options: Any) -> "WebSocket":
    """Answer the handshake. The caller has already decided that this client may connect (Host, Origin, cookie)."""
    h = request.headers
    key = (h.get("Sec-WebSocket-Key") or "").strip()
    tokens = {t.strip().lower() for t in h.get("Connection", "").split(",")}
    try:
        good = len(base64.b64decode(key, validate=True)) == 16
    except (binascii.Error, ValueError):
        good = False
    if request.command != "GET" or request.request_version != "HTTP/1.1" or not is_upgrade(request) or "upgrade" not in tokens or not good:
        raise Refused("not a WebSocket handshake")
    if h.get("Sec-WebSocket-Version", "").strip() != "13":
        raise Refused("unsupported WebSocket version")
    request.wfile.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept_key(key) + "\r\n\r\n").encode("ascii"))
    request.wfile.flush()
    request.close_connection = True
    return WebSocket(request.connection, request.rfile, **options)


class WebSocket:
    def __init__(self, sock: socket.socket, rfile: Any, *, max_message: int = 4096, silence: float | None = None, window: int = 6) -> None:
        """``silence``: seconds without a word after which the other side counts as gone (None: never)."""
        self.sock, self.rfile, self.max_message, self.window = sock, rfile, max_message, window
        self.closed = False
        self.code = 0
        self._must: deque[bytes] = deque()
        self._latest: bytes | None = None
        self._sent = self._acknowledged = 0
        self._cond = threading.Condition()
        self._closing: int | None = None
        self.dropped = 0
        try:
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
        except OSError:
            pass
        sock.settimeout(silence)
        self._writer = threading.Thread(target=self._write, name="ws-writer", daemon=True)
        self._writer.start()

    # ------------------------------------------------------------------------------------------------------------------ sending
    def send(self, text: str) -> None:
        self._put(frame(TEXT, text.encode("utf-8")))

    def _put(self, data: bytes) -> None:
        with self._cond:
            if self.closed or self._closing is not None:
                return
            if len(self._must) >= QUEUE_MAX:
                self._must.clear()
                self._closing = POLICY
            else:
                self._must.append(data)
            self._cond.notify_all()

    def send_latest(self, text: str) -> None:
        with self._cond:
            if self.closed or self._closing is not None:
                return
            if self._latest is not None:
                self.dropped += 1
            self._latest = frame(TEXT, text.encode("utf-8"))
            self._cond.notify_all()

    def acknowledge(self, count: int) -> None:
        """The device has received ``count`` of the ``send_latest`` messages of this connection."""
        with self._cond:
            if self._acknowledged < count <= self._sent:
                self._acknowledged = count
                self._cond.notify_all()

    def close(self, code: int = NORMAL) -> None:
        """Say goodbye after what must arrive has been sent. Returns at once."""
        with self._cond:
            if self._closing is None:
                self._closing = code
            self._latest = None
            self._cond.notify_all()

    def finish(self, code: int = NORMAL) -> None:
        """Close and wait until the goodbye has left: when the request's thread ends, ``http.server`` cuts the connection."""
        self.close(code)
        self._writer.join(2.0)

    def _write(self) -> None:
        try:
            while True:
                with self._cond:
                    while not (self._must or self._closing is not None or self.closed or (self._latest is not None and self._sent - self._acknowledged < self.window)):
                        self._cond.wait()
                    if self.closed:
                        return
                    if self._must:
                        data = b"".join(self._must)
                        self._must.clear()
                    elif self._closing is not None:
                        break
                    else:
                        data, self._latest = self._latest or b"", None
                        self._sent += 1
                self.sock.sendall(data)
            self.sock.sendall(frame(CLOSE, struct.pack("!H", self._closing or NORMAL)))
            time.sleep(0.05)                                          # let the goodbye leave before the connection is cut
        except OSError:
            pass
        self._cut()

    def _cut(self) -> None:
        with self._cond:
            self.closed = True
            self._cond.notify_all()
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass

    # ------------------------------------------------------------------------------------------------------------------ receiving
    def _exactly(self, n: int) -> bytes:
        data = self.rfile.read(n) if n else b""
        if data is None or len(data) != n:
            raise EOFError
        return data

    def receive(self) -> str | None:
        """The next message, or None when the connection is over (``code`` then says why)."""
        parts: list[bytes] = []
        size = 0
        try:
            while True:
                a, b = self._exactly(2)
                opcode, fin, n = a & 0x0F, bool(a & 0x80), b & 0x7F
                if a & 0x70:
                    raise _Fault(PROTOCOL_ERROR, "reserved bits")
                if not b & 0x80:
                    raise _Fault(PROTOCOL_ERROR, "a client must mask what it sends")
                if opcode >= 0x8 and (not fin or n > 125):
                    raise _Fault(PROTOCOL_ERROR, "bad control frame")
                if n == 126:
                    n = struct.unpack("!H", self._exactly(2))[0]
                elif n == 127:
                    n = struct.unpack("!Q", self._exactly(8))[0]
                if opcode < 0x8 and size + n > self.max_message:
                    raise _Fault(TOO_BIG, "message too large")
                mask = self._exactly(4)
                payload = unmask(self._exactly(n), mask)
                if opcode == CLOSE:
                    self.code = struct.unpack("!H", payload[:2])[0] if n >= 2 else NORMAL
                    self.finish(NORMAL)
                    return None
                if opcode == PING:
                    self._put(frame(PONG, payload))
                    continue
                if opcode == PONG:
                    continue
                if opcode == BINARY:
                    raise _Fault(UNSUPPORTED, "text only")
                if opcode not in (TEXT, CONTINUATION) or (opcode == TEXT) == bool(parts):
                    raise _Fault(PROTOCOL_ERROR, "unexpected frame")
                parts.append(payload)
                size += n
                if len(parts) > 64:
                    raise _Fault(POLICY, "too many fragments")
                if fin:
                    return b"".join(parts).decode("utf-8")
        except _Fault as e:
            self.code = e.code
        except UnicodeDecodeError:
            self.code = BAD_DATA
        except (EOFError, OSError, ValueError):                       # gone, silent for too long, or cut by ourselves
            self.code = self.code or 1006
            self._cut()
            return None
        self.finish(self.code)
        return None

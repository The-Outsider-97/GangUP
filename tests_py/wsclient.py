"""A small WebSocket client for the tests, written apart from slai/ws.py so that both have to agree with the standard and not only with each other."""
import base64
import json
import os
import socket
import struct


class Client:
    def __init__(self, port, path, *, host="127.0.0.1", headers=None, origin=None, cookie=None, host_header=None, timeout=5.0, raw=None):
        self.sock = socket.create_connection((host, port), timeout=timeout)
        name = host_header or f"{host}:{port}"
        lines = {"Host": name, "Upgrade": "websocket", "Connection": "keep-alive, Upgrade", "Sec-WebSocket-Key": base64.b64encode(os.urandom(16)).decode(), "Sec-WebSocket-Version": "13",
                 "Origin": origin if origin is not None else f"http://{name}"}
        if cookie:
            lines["Cookie"] = cookie
        lines.update(headers or {})
        self.sock.sendall(raw or (f"GET {path} HTTP/1.1\r\n" + "".join(f"{k}: {v}\r\n" for k, v in lines.items() if v is not None) + "\r\n").encode())
        self.buffer = b""
        while b"\r\n\r\n" not in self.buffer:
            got = self.sock.recv(4096)
            if not got:
                break
            self.buffer += got
        head, _, self.buffer = self.buffer.partition(b"\r\n\r\n")
        self.head = head.decode("latin-1")
        self.status = int(self.head.split(" ")[1]) if self.head else 0
        self.closed = None

    def _read(self, n):
        while len(self.buffer) < n:
            got = self.sock.recv(65536)
            if not got:
                raise ConnectionError("closed")
            self.buffer += got
        out, self.buffer = self.buffer[:n], self.buffer[n:]
        return out

    def frame(self, opcode, payload=b"", *, fin=True, mask=True, rsv=0, length=None):
        n = len(payload) if length is None else length
        first = (0x80 if fin else 0) | rsv | opcode
        bit = 0x80 if mask else 0
        head = struct.pack("!BB", first, bit | n) if n < 126 else struct.pack("!BBH", first, bit | 126, n) if n < 65536 else struct.pack("!BBQ", first, bit | 127, n)
        key = os.urandom(4) if mask else b""
        self.sock.sendall(head + key + (bytes(b ^ key[i % 4] for i, b in enumerate(payload)) if mask else payload))

    def text(self, text):
        self.frame(1, text.encode())

    def say(self, **message):
        self.text(json.dumps(message))

    def next(self):
        """(opcode, payload) of the next frame; a server never masks and never splits."""
        a, b = self._read(2)
        assert a & 0x80 and not a & 0x70 and not b & 0x80
        n = b & 0x7F
        if n == 126:
            n = struct.unpack("!H", self._read(2))[0]
        elif n == 127:
            n = struct.unpack("!Q", self._read(8))[0]
        data = self._read(n)
        if a & 0x0F == 8:
            self.closed = struct.unpack("!H", data[:2])[0] if data else 1005
        return a & 0x0F, data

    def message(self):
        """The next text, or None when the server has closed."""
        try:
            while True:
                op, data = self.next()
                if op == 8:
                    return None
                if op == 1:
                    return data.decode()
        except (ConnectionError, OSError):
            return None

    def until(self, wanted, tries=400):
        """Read on until ``wanted(message)``; ``message`` is the parsed JSON (host inputs: {"i": team, "m": ...})."""
        for _ in range(tries):
            text = self.message()
            if text is None:
                raise AssertionError(f"closed ({self.closed}) while waiting")
            m = {"t": "input", "team": int(text[1]), "m": json.loads(text[2:])} if text[0] == "i" else json.loads(text)
            if wanted(m):
                return m
        raise AssertionError("not received")

    def close(self):
        try:
            self.sock.close()
        except OSError:
            pass

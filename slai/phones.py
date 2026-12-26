"""Playing GangUP from phones: the room, its code and seats, and the second server the phones talk to.

The match itself runs in the host's browser. This module knows no rules: it decides who sits where and who may say what, and passes messages on.

* **The host's side** is one WebSocket on the ordinary server (127.0.0.1). The room exists exactly as long as that connection.
* **The phones' side** is a second listener on one private network address of this computer, open only while the room exists. All it has: the phone page, the files that
  page needs, ``/hello``, ``/join`` and the player connection ``/play``. Nothing of ``/v1``, no settings and nothing of the host.
* **Who is asking** is decided by a random key in an HttpOnly, SameSite=Strict cookie, of which only the hash is kept. A team named by a phone is thrown away.
* **What a phone may say** is the short list ``PHONE_SAYS``; everything else is refused and never reaches the host page.

Modelled on Chronos (``multiplayer.py``, ``lan.py``); standard library only.
"""
from __future__ import annotations

import hashlib
import http.cookies
import ipaddress
import json
import os
import re
import secrets
import socket
import sys
import threading
import time
import unicodedata
from collections import deque
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable
from urllib.parse import urlsplit

from . import qr, ws

LETTERS, DIGITS = "ABCDEFGHJKMNPQRSTUVWXYZ", "23456789"                # no I, L, O, 0 or 1: they are misread
CODE_LENGTH = 4
NAME_MAX = 16
COOKIE = "gangup_seat"
DEFAULT_PORT = 8766
MODES = ("pvn", "pvs", "pvp")
VIEWS = ("all", "shared")
PRIVATE = tuple(ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "100.64.0.0/10"))
VIRTUAL = re.compile(r"vethernet|virtual|vmware|vbox|hyper-v|wsl|docker|^br-|^veth|virbr|loopback|tap|tun|bluetooth", re.IGNORECASE)

PHONE_SAYS = ("mode", "ready", "leave", "c", "a", "k", "h")           # choose the mode, ready, leave, held controls, one-off action, received, still here
PHONE_MESSAGE = 2048                                                  # bytes
HOST_MESSAGE = 512 * 1024
MESSAGES_PER_S, MESSAGE_BURST = 150.0, 300.0                          # of one phone
REQUESTS_PER_S, REQUEST_BURST = 40.0, 160.0                           # of one address
CONNECTIONS_PER_ADDRESS, CONNECTIONS_MAX = 32, 96 
SILENCE_S = 4.0                                                       # a phone speaks every 0.1 s in a match and every second otherwise
AWAY_S = 60.0                                                         # after this the host may give the seat of a missing player away

# Everything the phone page consists of. tests_py/test_phones.py checks that it is neither more nor less than what the page loads.
FILES = {
    "/": ("phone.html", "text/html; charset=utf-8"),
    "/phone.css": ("phone.css", "text/css; charset=utf-8"),
    **{f"/js/{f}.js": (f"js/{f}.js", "text/javascript; charset=utf-8") for f in (
        "client/phone/main", "client/phone/link", "client/phone/map", "client/phone/touch", "client/phone/timeline", "client/phone/viewer", "client/phone/tilt", "client/phones/protocol",
        "client/cameras", "client/flatCamera", "client/drive", "client/prefs", "client/view3d/lightfield", "engine/constants", "engine/geom",
        # first person: loaded only when somebody chooses it. Drawing only; no map is in here, a phone learns of walls by seeing them
        "client/phone/first", "client/lighting", *(f"client/view3d/{m}" for m in ("aim", "camera", "covers", "frame", "models", "pick", "pose", "quality", "scene", "space", "spring")))},
    "/assets/models/models.json": ("assets/models/models.json", "application/json; charset=utf-8"),
    "/assets/models/models.bin": ("assets/models/models.bin", "application/octet-stream"),
}


@dataclass(frozen=True)
class Limits:
    code_minutes: float = 30
    join_attempts: int = 8                                            # wrong codes one address may send per minute
    room_attempts: int = 40                                           # wrong codes from everybody in ten minutes before the code stops working
    session_hours: int = 12


class Problem(Exception):
    def __init__(self, status: int, code: str, text: str) -> None:
        super().__init__(text)
        self.status, self.code, self.text = status, code, text


# ---------------------------------------------------------------------------------------------------------------------- small helpers
def make_code() -> str:
    while True:
        code = "".join(secrets.choice(LETTERS + DIGITS) for _ in range(CODE_LENGTH))
        if any(c in LETTERS for c in code) and any(c in DIGITS for c in code):   # never a word, never a year
            return code


def normalize_code(raw: Any) -> str:
    code = re.sub(r"[\s-]", "", raw).upper() if isinstance(raw, str) and len(raw) <= 32 else ""
    if len(code) != CODE_LENGTH or not code.isascii() or not code.isalnum():
        raise Problem(400, "code_form", "The code has 4 letters and digits.")
    return code


def clean_name(raw: Any) -> str:
    """1 to 16 visible characters; control, formatting and direction-changing characters are removed. The pages show it as text, never as markup."""
    text = raw if isinstance(raw, str) and len(raw) <= 200 else ""
    text = "".join(c if unicodedata.category(c)[0] not in "CZ" else " " if unicodedata.category(c) == "Zs" else "" for c in unicodedata.normalize("NFKC", text))
    name = " ".join(text.split())
    if not 1 <= len(name) <= NAME_MAX:
        raise Problem(400, "name", f"Enter a name of 1 to {NAME_MAX} characters.")
    return name


def key_hash(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8", "replace")).hexdigest()


def cookie_key(header: str) -> str | None:
    jar: http.cookies.SimpleCookie = http.cookies.SimpleCookie()
    try:
        jar.load(header)
    except http.cookies.CookieError:
        return None
    m = jar.get(COOKIE)
    return m.value if m is not None and 0 < len(m.value) <= 128 else None


def on_private_network(address: str) -> bool:
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    return any(ip in net for net in PRIVATE)


def _interfaces() -> list[tuple[str, str]]:
    try:
        import psutil                                                 # the names help to choose; without it the addresses alone do
        up = {name for name, stat in psutil.net_if_stats().items() if stat.isup}
        return [(name, a.address) for name, rows in psutil.net_if_addrs().items() if name in up for a in rows if a.family == socket.AF_INET]
    except Exception:  # noqa: BLE001
        pass
    try:
        return [("", a) for a in socket.gethostbyname_ex(socket.gethostname())[2]]
    except OSError:
        return []


def _default_address() -> str | None:
    """The address used towards other networks. Connecting a UDP socket only asks the routing table; nothing is sent."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        try:
            probe.connect(("192.0.2.1", 9))
            return str(probe.getsockname()[0])
        except OSError:
            return None


def lan_addresses() -> list[dict[str, Any]]:
    """This computer's private network addresses, the likeliest first. Public and loopback addresses are never offered."""
    default = _default_address()
    rows = _interfaces() + ([("", default)] if default else [])
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for name, address in rows:
        if address in seen or not on_private_network(address):
            continue
        seen.add(address)
        out.append({"address": address, "name": name, "virtual": bool(VIRTUAL.search(name)), "likely": address == default, "linkLocal": ipaddress.ip_address(address).is_link_local})
    return sorted(out, key=lambda a: (a["linkLocal"], a["virtual"], not a["likely"], a["address"]))


class Bucket:
    """So many per second, with room for a burst."""

    def __init__(self, rate: float, burst: float, clock: Callable[[], float]) -> None:
        self.rate, self.burst, self.clock = rate, burst, clock
        self.left, self.at = burst, clock()

    def take(self) -> bool:
        now = self.clock()
        self.left = min(self.burst, self.left + (now - self.at) * self.rate)
        self.at = now
        if self.left < 1.0:
            return False
        self.left -= 1.0
        return True


def dumps(value: Any) -> str:
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False)


# ---------------------------------------------------------------------------------------------------------------------- the room
@dataclass
class Player:
    name: str
    key: str                                                          # hash of the key in the cookie
    expires: float
    ready: bool = False
    link: ws.WebSocket | None = None
    away_since: float | None = None

    @property
    def online(self) -> bool:
        return self.link is not None


@dataclass
class Room:
    host: ws.WebSocket
    code: str = ""
    code_until: float = 0.0
    code_dead: bool = False                                           # too many wrong codes: only a new one opens the room again
    stage: str = "lobby"                                              # lobby -> match -> over -> lobby
    mode: str | None = None
    seats: list[Player | None] = field(default_factory=lambda: [None, None])      # Green, Red
    leader: Player | None = None                                      # the first phone: it chooses the mode
    match: int = 0
    info: dict[str, Any] = field(default_factory=lambda: {"view": "all", "map": "", "difficulty": ""})


class Phones:
    """At most one room: this is one computer with one screen."""

    def __init__(self, dist_dir: str, *, port: int = DEFAULT_PORT, addresses: Callable[[], list[dict[str, Any]]] | None = None, clock: Callable[[], float] = time.monotonic,
                 limits: Limits = Limits(), quiet: bool = True) -> None:
        self.dist, self.port, self.addresses, self.clock, self.limits, self.quiet = dist_dir, port, addresses or lan_addresses, clock, limits, quiet
        self.lock = threading.RLock()
        self.room: Room | None = None
        self.listener: Listener | None = None
        self.failures: dict[str, deque[float]] = {}
        self.all_failures: deque[float] = deque(maxlen=256)
        self._switch = sys.getswitchinterval()

    # ------------------------------------------------------------------------------------------------------------------ the host page
    def host(self, link: ws.WebSocket) -> None:
        """Serve the host page's connection until it ends. The room ends with it."""
        with self.lock:
            if self.room is not None:
                link.send(dumps({"t": "problem", "code": "busy", "text": "Phones are already connected to another GangUP window on this computer. Close that one first."}))
                link.close(ws.POLICY)
            else:
                self.room = Room(link)
                self._new_code(self.room)
        if self.room is None or self.room.host is not link:
            while link.receive() is not None:
                pass
            return
        room = self.room
        sys.setswitchinterval(0.001)                                  # SLAI may be thinking in the same process: a player's input should not wait 5 ms per hop for it
        threading.Thread(target=self._beat, args=(room,), name="phones-beat", daemon=True).start()
        try:
            self._try(room, lambda: self._listen(None))
            while (text := link.receive()) is not None:
                if text[:2] in ("s0", "s1"):                          # a picture of the match for one seat: passed on unread, the newest counts
                    p = room.seats[int(text[1])]
                    if p is not None and p.link is not None and room.stage == "match":
                        p.link.send_latest(text[2:])
                    continue
                self._try(room, lambda t=text: self._host_says(room, t))
        finally:
            self._end(room)

    def _beat(self, room: Room) -> None:
        """A word to every phone each second, also while the match is paused or the host's window sleeps: a phone that hears nothing knows that the connection is gone."""
        while self.room is room:
            for p in list(room.seats):
                if p is not None and (link := p.link) is not None:
                    link.send('{"t":"h"}')
            time.sleep(1.0)

    def _try(self, room: Room, act: Callable[[], None]) -> None:
        try:
            with self.lock:
                act()
        except Problem as e:
            room.host.send(dumps({"t": "problem", "code": e.code, "text": e.text}))
        except (ValueError, KeyError, TypeError, IndexError):
            room.host.send(dumps({"t": "problem", "code": "message", "text": "The server did not understand the page. Reload it."}))

    def _host_says(self, room: Room, text: str) -> None:
        m = json.loads(text)
        what = m["t"]
        if what == "to":                                              # something that must arrive: map parts, events, settings, pause
            p = room.seats[int(m["team"])]
            if p is not None and p.link is not None:
                p.link.send(dumps(m["m"]))
            return
        if what == "h":
            return
        if what == "address":
            if any(room.seats) and room.stage != "over":
                raise Problem(409, "address", "Remove the players before you change the address: they would lose the connection.")
            self._listen(str(m["address"]))
        elif what == "code":
            self._new_code(room)
        elif what == "info":
            view = m.get("view")
            if view not in VIEWS:
                raise ValueError("view")
            if room.stage == "match":
                raise Problem(409, "stage", "That is fixed once the match has started.")
            if view != room.info["view"]:
                self._unready(room)                                   # nobody is ready for a view they have not seen
            room.info = {"view": view, "map": str(m.get("map", ""))[:40], "difficulty": str(m.get("difficulty", ""))[:20]}
        elif what == "swap":
            if room.stage == "match" or room.mode != "pvp":
                raise Problem(409, "stage", "Sides can be swapped before a match between two players.")
            room.seats.reverse()
            self._unready(room)
        elif what == "remove":
            if room.stage == "match":
                raise Problem(409, "stage", "A player can be removed before the start, or replaced after being away for a minute.")
            self._vacate(room, int(m["team"]), "removed")
        elif what == "start":
            self._start(room)
        elif what == "again":                                         # straight into the next match: the same players, sides, mode and view
            if room.stage != "over":
                raise Problem(409, "stage", "Playing again is possible when a match has ended.")
            self._start(room, again=True)
        elif what == "over":
            if room.stage == "match":
                room.stage = "over"
                self._unready(room)
        elif what == "lobby":                                         # a rematch, or the host ended the match
            room.stage = "lobby"
            self._unready(room)
        elif what == "free":
            team = int(m["team"])
            p = room.seats[team]
            if room.stage != "match" or p is None or p.online or p.away_since is None or self.clock() - p.away_since < AWAY_S:
                raise Problem(409, "away", "A seat can be given away when its player has been gone for 60 seconds.")
            self._vacate(room, team, "replaced")
            self._new_code(room)
        else:
            raise ValueError("unknown")
        self._changed(room)

    def _start(self, room: Room, again: bool = False) -> None:
        if room.stage == "match":
            raise Problem(409, "stage", "The match is running.")
        need = (0, 1) if room.mode == "pvp" else (0,)
        players = [room.seats[t] for t in need]
        if room.mode is None or any(p is None for p in players):
            raise Problem(409, "waiting", "Not everybody is here yet.")
        if not all(p is not None and p.online and (p.ready or again) for p in players):
            raise Problem(409, "waiting", "Every player has to be connected first." if again else "Every player has to be connected and press Ready first.")
        room.stage = "match"
        room.match += 1
        room.host.send(dumps({"t": "started", "match": room.match, "mode": room.mode, "names": [p.name if p else None for p in room.seats]}))

    def _new_code(self, room: Room) -> None:
        old = room.code
        while (code := make_code()) == old:
            pass
        room.code, room.code_until, room.code_dead = code, self.clock() + self.limits.code_minutes * 60, False
        self.all_failures.clear()

    @staticmethod
    def _unready(room: Room) -> None:
        for p in room.seats:
            if p is not None:
                p.ready = False

    def _vacate(self, room: Room, team: int, why: str) -> None:
        p = room.seats[team]
        if p is None:
            return
        room.seats[team] = None
        if p.link is not None:
            p.link.send(dumps({"t": "gone", "why": why}))
            p.link.close(ws.NORMAL)
            p.link = None
        if room.leader is p:
            room.leader = next((q for q in room.seats if q is not None), None)
        if room.stage != "match":
            if room.mode != "pvp" and room.seats[0] is None:
                room.seats.reverse()
            if not any(room.seats):
                room.mode = None                                      # the next first phone chooses again
            self._unready(room)

    def _end(self, room: Room) -> None:
        with self.lock:
            if self.room is not room:
                return
            self.room = None
            for p in room.seats:
                if p is not None and p.link is not None:
                    p.link.send(dumps({"t": "gone", "why": "closed"}))
                    p.link.close(ws.GOING_AWAY)
            listener, self.listener = self.listener, None
            sys.setswitchinterval(self._switch)
        if listener is not None:
            threading.Timer(0.5, listener.stop).start()               # the goodbye still has to get out

    def close(self) -> None:
        with self.lock:
            room = self.room
        if room is not None:
            room.host.close(ws.GOING_AWAY)
            self._end(room)

    # ------------------------------------------------------------------------------------------------------------------ the second listener
    def _listen(self, address: str | None) -> None:
        found = self.addresses()
        chosen = next((a["address"] for a in found if address is None or a["address"] == address), None)
        if chosen is None:
            raise Problem(409, "network", "That is not a private network address of this computer." if found else
                          "This computer is in no local network. Connect it to the same Wi-Fi or cable network as the phones.")
        if self.listener is not None:
            if self.listener.address == chosen:
                return
            self.listener.stop()
            self.listener = None
        for port in (self.port, 0):
            try:
                self.listener = Listener(self, chosen, port)
                break
            except OSError:
                continue
        if self.listener is None:
            raise Problem(409, "network", f"GangUP could not open {chosen}. Choose another address.")
        threading.Thread(target=self.listener.serve_forever, kwargs={"poll_interval": 0.1}, name="phones", daemon=True).start()
        if self.room is not None:
            self._changed(self.room)

    # ------------------------------------------------------------------------------------------------------------------ joining
    def find(self, key: str | None) -> tuple[Room, int, Player] | None:
        room = self.room
        if room is None or key is None:
            return None
        hashed = key_hash(key)
        for team, p in enumerate(room.seats):
            if p is not None and secrets.compare_digest(p.key, hashed) and p.expires > self.clock():
                return room, team, p
        return None

    def join(self, address: str, body: Any, key: str | None) -> str | None:
        """Take a seat with the code. Returns the new key for this browser, or None when it already has a seat."""
        with self.lock:
            now = self.clock()
            if self.find(key) is not None:
                return None
            if len(self.failures) > 256:
                self.failures = {a: q for a, q in self.failures.items() if q and q[-1] > now - 60}
            mine = self.failures.setdefault(address, deque(maxlen=64))
            while mine and mine[0] <= now - 60:
                mine.popleft()
            if len(mine) >= self.limits.join_attempts:
                raise Problem(429, "attempts", f"Too many wrong codes. Try again in {max(1, round(mine[0] + 60 - now))} seconds.")
            if not isinstance(body, dict):
                raise Problem(400, "request", "That request is not valid.")
            code, name = normalize_code(body.get("code")), clean_name(body.get("name"))
            room = self.room
            if room is None:
                raise Problem(409, "closed", "The host has closed the match.")
            if not secrets.compare_digest(room.code, code):
                mine.append(now)
                self.all_failures.append(now)
                if sum(1 for t in self.all_failures if t > now - 600) >= self.limits.room_attempts and not room.code_dead:
                    room.code_dead = True
                    self._changed(room)
                raise Problem(403, "code_wrong", "That code is not right. Look at the big screen.")
            if room.code_dead:
                raise Problem(403, "code_dead", "Too many wrong codes were tried. Ask the host for a new code.")
            if now >= room.code_until:
                raise Problem(403, "code_expired", "That code has expired. Ask the host for a new one.")
            free = [t for t in ((0, 1) if room.mode in (None, "pvp") else (0,)) if room.seats[t] is None]
            if not free:
                raise Problem(409, "full", "This match is full.")
            if any(p is not None and p.name.casefold() == name.casefold() for p in room.seats):
                raise Problem(409, "name", "The other player already uses that name. Choose another.")
            secret = secrets.token_urlsafe(32)
            p = Player(name, key_hash(secret), now + self.limits.session_hours * 3600, away_since=now)
            room.seats[free[0]] = p
            if room.leader is None:
                room.leader = p
            self._changed(room)
            return secret

    # ------------------------------------------------------------------------------------------------------------------ a phone's connection
    def phone(self, link: ws.WebSocket, key: str | None) -> None:
        with self.lock:
            found = self.find(key)
            if found is None:
                link.send(dumps({"t": "gone", "why": "unknown"}))
                link.close(ws.POLICY)
                return
            room, team, p = found
            old, p.link, p.away_since = p.link, link, None
            if old is not None:                                       # the same player in a second tab, or back before the old connection was missed: the newest counts
                old.send(dumps({"t": "gone", "why": "elsewhere"}))
                old.close(ws.NORMAL)
            self._changed(room)
            room.host.send(dumps({"t": "online", "team": team, "on": True}))
        bucket = Bucket(MESSAGES_PER_S, MESSAGE_BURST, self.clock)
        while (text := link.receive()) is not None:
            if not bucket.take():
                link.close(ws.POLICY)
                break
            with self.lock:
                if p.link is not link:
                    break
                try:
                    self._phone_says(room, p, link, text)
                except (ValueError, KeyError, TypeError, RecursionError):
                    link.close(ws.POLICY)
                    break
        with self.lock:
            if p.link is link:
                p.link, p.away_since = None, self.clock()
                if self.room is room and p in room.seats:
                    if room.stage != "match":
                        p.ready = False
                    room.host.send(dumps({"t": "online", "team": room.seats.index(p), "on": False}))
                    self._changed(room)

    def _phone_says(self, room: Room, p: Player, link: ws.WebSocket, text: str) -> None:
        m = json.loads(text)
        what = m["t"]
        if what == "h":
            return
        if what == "k":
            link.acknowledge(int(m["n"]))
            return
        team = room.seats.index(p)                                    # never what the phone says
        if what in ("c", "a"):
            if room.stage == "match":
                for claimed in ("team", "seat", "source"):
                    m.pop(claimed, None)
                room.host.send(f"i{team}" + dumps(m))
            return
        if what not in PHONE_SAYS:
            link.send(dumps({"t": "refused", "what": str(what)[:24], "text": "Only the host can do that."}))
            return
        if room.stage == "match":
            link.send(dumps({"t": "refused", "what": what, "text": "Not during a match."}))
            return
        if what == "leave":
            self._vacate(room, team, "left")
        elif what == "ready":
            if not isinstance(m["on"], bool):
                raise ValueError("ready")
            p.ready = m["on"] and room.mode is not None
        elif what == "mode":
            if m["mode"] not in MODES:
                raise ValueError("mode")
            if p is not room.leader:
                link.send(dumps({"t": "refused", "what": what, "text": "The first player chooses the mode."}))
                return
            if m["mode"] != "pvp" and all(room.seats):
                link.send(dumps({"t": "refused", "what": what, "text": "Another player has joined. The host can remove them if you want to play against the computer."}))
                return
            if m["mode"] != room.mode:
                room.mode = m["mode"]
                if room.mode != "pvp" and room.seats[0] is None:
                    room.seats.reverse()                              # against the computer a person is always Green
                self._unready(room)
        self._changed(room)

    # ------------------------------------------------------------------------------------------------------------------ what everybody is told
    def _changed(self, room: Room) -> None:
        now = self.clock()
        players = [None if p is None else {"name": p.name, "ready": p.ready, "online": p.online, "leader": p is room.leader} for p in room.seats]
        common = {"stage": room.stage, "mode": room.mode, "match": room.match, "players": players}
        li = self.listener
        url = f"http://{li.address}:{li.server_address[1]}/" if li is not None else None
        room.host.send(dumps({"t": "room", **common, "code": room.code, "codeLeft": max(0, round(room.code_until - now)), "codeDead": room.code_dead, "url": url, "qr": qr.matrix(url) if url else None,
                              "address": li.address if li is not None else None, "addresses": self.addresses(), "visitors": len(li.visitors) if li is not None else 0,
                              "away": [None if p is None or p.away_since is None else round(now - p.away_since, 1) for p in room.seats]}))
        for team, p in enumerate(room.seats):
            if p is not None and p.link is not None:
                info = {"map": room.info["map"], **({"view": room.info["view"]} if room.mode == "pvp" else {"difficulty": room.info["difficulty"]})}
                p.link.send(dumps({"t": "room", **common, "team": team, "leader": p is room.leader, "info": info}))

    def visited(self) -> None:
        with self.lock:
            if self.room is not None:
                self._changed(self.room)


# ---------------------------------------------------------------------------------------------------------------------- the server the phones see
class Listener(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name == "posix"                          # on Windows it would let another program take the port
    request_queue_size = 32

    def __init__(self, phones: Phones, address: str, port: int) -> None:
        super().__init__((address, port), PhoneHandler)
        self.phones, self.address = phones, address
        self.host = f"{address}:{self.server_address[1]}"
        self.guard = threading.Lock()
        self.connections: dict[str, int] = {}
        self.buckets: dict[str, Bucket] = {}
        self.visitors: set[str] = set()

    def stop(self) -> None:
        self.shutdown()
        self.server_close()

    def verify_request(self, request: Any, client_address: Any) -> bool:
        peer = str(client_address[0])
        if not (on_private_network(peer) or peer == self.address):
            return False
        with self.guard:
            if sum(self.connections.values()) >= CONNECTIONS_MAX or self.connections.get(peer, 0) >= CONNECTIONS_PER_ADDRESS:
                return False
            self.connections[peer] = self.connections.get(peer, 0) + 1
        return True

    def process_request_thread(self, request: Any, client_address: Any) -> None:
        try:
            super().process_request_thread(request, client_address)
        finally:
            peer = str(client_address[0])
            with self.guard:
                left = self.connections.get(peer, 1) - 1
                if left > 0:
                    self.connections[peer] = left
                else:
                    self.connections.pop(peer, None)

    def allow(self, peer: str) -> bool:
        with self.guard:
            if len(self.buckets) > 256:
                self.buckets.clear()
            return self.buckets.setdefault(peer, Bucket(REQUESTS_PER_S, REQUEST_BURST, self.phones.clock)).take()

    def handle_error(self, request: Any, client_address: Any) -> None:
        if not isinstance(sys.exc_info()[1], OSError):                # a phone that went away is nothing to report
            super().handle_error(request, client_address)


class PhoneHandler(BaseHTTPRequestHandler):
    server: Listener
    protocol_version = "HTTP/1.1"
    server_version, sys_version = "GangUP", ""
    timeout = 15

    def log_message(self, fmt: str, *args: Any) -> None:
        if not self.server.phones.quiet:
            sys.stderr.write("[phones] " + fmt % args + "\n")

    def _answer(self, status: int, body: bytes, kind: str, cookie: str | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache" if status == 200 and not kind.startswith("application/json") else "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy", f"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' ws://{self.server.host}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
        if cookie is not None:
            self.send_header("Set-Cookie", cookie)
        if status >= 400:
            self.close_connection = True
            self.send_header("Connection", "close")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, status: int, value: Any, cookie: str | None = None) -> None:
        self._answer(status, dumps(value).encode("utf-8"), "application/json; charset=utf-8", cookie)

    def _problem(self, e: Problem) -> None:
        self._json(e.status, {"error": e.code, "text": e.text})

    def _checked(self, *, change: bool) -> str:
        """Limits, the Host header and, for a change, the page it comes from. Returns the path."""
        peer = str(self.client_address[0])
        if not self.server.allow(peer):
            raise Problem(429, "busy", "Too many requests. Wait a moment.")
        if (self.headers.get("Host") or "").lower() != self.server.host or len(self.headers.get_all("Host") or []) != 1:
            raise Problem(421, "host", "Open the address exactly as the big screen shows it.")
        origin = self.headers.get("Origin")
        if (change or origin is not None) and origin != f"http://{self.server.host}":
            raise Problem(403, "origin", "That request came from another page.")
        if peer != self.server.address:
            with self.server.guard:
                new = peer not in self.server.visitors and len(self.server.visitors) < 64
                if new:
                    self.server.visitors.add(peer)
            if new:
                self.server.phones.visited()
        return urlsplit(self.path).path

    def do_GET(self) -> None:  # noqa: N802
        try:
            path = self._checked(change=ws.is_upgrade(self))
            if path == "/play":
                return self._play()
            if path == "/hello":
                with self.server.phones.lock:
                    seated = self.server.phones.find(cookie_key(self.headers.get("Cookie", ""))) is not None
                return self._json(200, {"game": "GangUP", "seated": seated})
            if path not in FILES:
                raise Problem(404, "not_found", "Not found.")
            name, kind = FILES[path]
            try:
                with open(os.path.join(self.server.phones.dist, *name.split("/")), "rb") as f:
                    data = f.read()
            except OSError:
                raise Problem(404, "not_found", "The phone page has not been built.") from None
            self._answer(200, data, kind)
        except Problem as e:
            self._problem(e)

    do_HEAD = do_GET

    def do_POST(self) -> None:  # noqa: N802
        try:
            if self._checked(change=True) != "/join":
                raise Problem(404, "not_found", "Not found.")
            length = self.headers.get("Content-Length", "")
            if not length.isdigit() or self.headers.get("Transfer-Encoding"):
                raise Problem(411, "request", "That request is not valid.")
            if int(length) > PHONE_MESSAGE:
                raise Problem(413, "request", "That request is too large.")
            if self.headers.get("Content-Type", "").split(";")[0].strip().lower() != "application/json":
                raise Problem(415, "request", "That request is not valid.")
            try:
                body = json.loads(self.rfile.read(int(length)))
            except (ValueError, RecursionError):
                raise Problem(400, "request", "That request is not valid.") from None
            phones = self.server.phones
            key = phones.join(str(self.client_address[0]), body, cookie_key(self.headers.get("Cookie", "")))
            self._json(200, {"seated": True}, None if key is None else f"{COOKIE}={key}; Path=/; HttpOnly; SameSite=Strict; Max-Age={phones.limits.session_hours * 3600}")
        except Problem as e:
            self._problem(e)

    def _play(self) -> None:
        phones, key = self.server.phones, cookie_key(self.headers.get("Cookie", ""))
        try:
            link = ws.upgrade(self, max_message=PHONE_MESSAGE, silence=SILENCE_S)
        except ws.Refused:
            raise Problem(400, "request", "That request is not valid.") from None
        phones.phone(link, key)
        link.finish()

    def _other(self) -> None:
        self._problem(Problem(405, "method", "Not possible."))

    do_PUT = do_DELETE = do_PATCH = do_OPTIONS = _other

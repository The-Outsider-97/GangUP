"""slai/phones.py over real connections: code, seats, modes, who may do what, the boundary of the second listener, lost connections."""
import http.client
import json
import os
import re
import tempfile
import threading
import time
import unittest

from slai import phones as P
from slai.server import serve

from .wsclient import Client

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HERE = {"address": "127.0.0.1", "name": "test", "virtual": False, "likely": True, "linkLocal": False}


class Clock:
    """The real clock, which a test can put forward."""

    def __init__(self):
        self.extra = 0.0

    def __call__(self):
        return time.monotonic() + self.extra


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.clock = Clock()
        self.srv = serve("127.0.0.1", 0, dist_dir=os.path.join(ROOT, "dist"), quiet=True, adaptive=os.path.join(self.tmp.name, "a.json"),
                         phones={"port": 0, "addresses": lambda: [HERE], "clock": self.clock})
        threading.Thread(target=self.srv.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        self.main = self.srv.server_address[1]
        self.open = []

    def tearDown(self):
        for c in self.open:
            c.close()
        self.srv.phones.close()
        self.srv.shutdown()
        self.srv.server_close()
        self.tmp.cleanup()

    # helpers
    def host(self):
        h = Client(self.main, "/phones/host")
        self.open.append(h)
        self.assertEqual(h.status, 101)
        r = h.until(lambda m: m["t"] == "room" and m["url"])
        self.code, self.port = r["code"], int(re.search(r":(\d+)/", r["url"]).group(1))
        return h

    def http(self, method, path, body=None, headers=None, port=None, raw=False):
        port = port or self.port
        c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        h = {"Origin": f"http://127.0.0.1:{port}", "Content-Type": "application/json", **(headers or {})}
        c.request(method, path, body if raw else None if body is None else json.dumps(body), {k: v for k, v in h.items() if v is not None})
        r = c.getresponse()
        data = r.read()
        c.close()
        return r, data

    def join(self, name="Ada", code=None, cookie=None):
        r, data = self.http("POST", "/join", {"code": code or self.code, "name": name}, {"Cookie": cookie} if cookie else None)
        self.cookie_line = r.getheader("Set-Cookie") or ""
        return r.status, json.loads(data), self.cookie_line.split(";")[0]

    def phone(self, name="Ada"):
        status, body, cookie = self.join(name)
        self.assertEqual(status, 200, body)
        return self.link(cookie), cookie

    def link(self, cookie, **kw):
        c = Client(self.port, "/play", cookie=cookie, **kw)
        self.open.append(c)
        return c

    def pair(self):
        """A host and two seated, ready players in PvP."""
        h = self.host()
        a, ca = self.phone("Ada")
        a.say(t="mode", mode="pvp")
        h.until(lambda m: m["t"] == "room" and m["mode"] == "pvp")
        b, cb = self.phone("Bo")
        for p in (a, b):
            p.say(t="ready", on=True)
        h.until(lambda m: m["t"] == "room" and all(p and p["ready"] and p["online"] for p in m["players"]))
        return h, a, b, ca, cb

    def match(self):
        h, a, b, ca, cb = self.pair()
        h.say(t="start")
        h.until(lambda m: m["t"] == "started")
        for p in (a, b):
            p.until(lambda m: m["t"] == "room" and m["stage"] == "match")
        return h, a, b, ca, cb


class CodeTests(Base):
    def test_codes_have_no_look_alikes_and_are_random(self):
        codes = {P.make_code() for _ in range(500)}
        self.assertGreater(len(codes), 490)
        for c in codes:
            self.assertRegex(c, r"^[A-HJKMNP-Z2-9]{4}$")
            self.assertTrue(re.search("[A-Z]", c) and re.search("[2-9]", c))

    def test_upper_and_lower_case_spaces_and_dashes(self):
        self.host()
        c = self.code.lower()
        self.assertEqual(self.join("Ada", f" {c[:2]}-{c[2:]} ")[0], 200)

    def test_wrong_codes_are_limited_per_device_and_in_all(self):
        h = self.host()
        wrong = "ZZZ2" if self.code != "ZZZ2" else "ZZZ3"
        for _ in range(8):
            self.assertEqual(self.join("Eve", wrong)[1]["error"], "code_wrong")
        status, body, _ = self.join("Eve", self.code)                 # now even the right one does not help
        self.assertEqual((status, body["error"]), (429, "attempts"))
        self.clock.extra += 61
        for i in range(32):
            if i % 8 == 0:
                self.clock.extra += 61
            self.join("Eve", wrong)
        self.clock.extra += 61
        self.assertEqual(self.join("Ada")[1]["error"], "code_dead")
        self.assertTrue(h.until(lambda m: m["t"] == "room" and m["codeDead"]))
        h.say(t="code")
        self.code = h.until(lambda m: m["t"] == "room" and not m["codeDead"])["code"]
        self.assertEqual(self.join("Ada")[0], 200)

    def test_a_code_lasts_thirty_minutes_and_a_new_one_replaces_it(self):
        h = self.host()
        self.clock.extra += 29 * 60
        self.assertEqual(self.join("Ada")[0], 200)
        self.clock.extra += 61
        self.assertEqual(self.join("Bo")[1]["error"], "code_expired")
        old = self.code
        h.say(t="code")
        self.code = h.until(lambda m: m["t"] == "room" and m["code"] != old)["code"]
        self.assertEqual(self.join("Bo", old)[1]["error"], "code_wrong")
        self.assertEqual(self.join("Bo")[0], 200)

    def test_names(self):
        self.host()
        for bad in ("", "   ", "x" * 17, "\u202e\u200b", None, 5):
            self.assertEqual(self.join(bad)[0], 400 if bad != "x" else 200, repr(bad))
        a = self.link(self.join("  <b>A\u202eda</b> \n ")[2])
        self.assertEqual(a.until(lambda m: m["t"] == "room")["players"][0]["name"], "<b>Ada</b>")   # kept as text: the pages never use it as markup
        self.assertEqual(self.join("<B>ADA</B>")[1]["error"], "name")


class SeatTests(Base):
    def test_first_is_green_and_chooses_the_mode_second_is_red_third_finds_it_full(self):
        h = self.host()
        a, _ = self.phone("Ada")
        r = a.until(lambda m: m["t"] == "room")
        self.assertEqual((r["team"], r["leader"], r["mode"]), (0, True, None))
        a.say(t="mode", mode="pvp")
        b, _ = self.phone("Bo")
        r = b.until(lambda m: m["t"] == "room" and m["mode"] == "pvp")
        self.assertEqual((r["team"], r["leader"]), (1, False))
        b.say(t="mode", mode="pvn")
        self.assertIn("first player", b.until(lambda m: m["t"] == "refused")["text"])
        a.say(t="mode", mode="pvn")
        self.assertIn("Another player", a.until(lambda m: m["t"] == "refused")["text"])
        status, body, cookie = self.join("Cy")
        self.assertEqual((status, body["error"], body["text"], cookie), (409, "full", "This match is full.", ""))
        h.say(t="remove", team=1)
        self.assertEqual(b.until(lambda m: m["t"] == "gone")["why"], "removed")
        self.assertEqual(self.join("Cy")[0], 200)

    def test_against_the_computer_there_is_one_seat(self):
        for mode in ("pvn", "pvs"):
            h = self.host()
            a, _ = self.phone("Ada")
            a.say(t="mode", mode=mode)
            h.until(lambda m: m["t"] == "room" and m["mode"] == mode)
            self.assertEqual(self.join("Bo")[1]["error"], "full")
            h.say(t="start")
            self.assertIn("Ready", h.until(lambda m: m["t"] == "problem")["text"])
            a.say(t="ready", on=True)
            h.until(lambda m: m["t"] == "room" and m["players"][0]["ready"])
            h.say(t="start")
            s = h.until(lambda m: m["t"] == "started")
            self.assertEqual((s["mode"], s["names"]), (mode, ["Ada", None]))
            h.close()
            self.assertEqual(a.until(lambda m: m["t"] == "gone")["why"], "closed")
            time.sleep(0.7)

    def test_swapping_and_a_new_view_ask_for_ready_again_and_the_view_is_told_first(self):
        h, a, b, _, _ = self.pair()
        h.say(t="info", view="shared", map="Ruins", difficulty="hard")
        r = a.until(lambda m: m["t"] == "room" and m["info"].get("view") == "shared")
        self.assertEqual([p["ready"] for p in r["players"]], [False, False])
        self.assertEqual(r["info"], {"map": "Ruins", "view": "shared"})
        for p in (a, b):
            p.say(t="ready", on=True)
        h.until(lambda m: m["t"] == "room" and all(p["ready"] for p in m["players"]))
        h.say(t="swap")
        r = a.until(lambda m: m["t"] == "room" and m["team"] == 1)
        self.assertEqual([p["ready"] for p in r["players"]], [False, False])
        self.assertTrue(r["leader"], "whoever came first still chooses")
        h.say(t="start")
        self.assertEqual(h.until(lambda m: m["t"] == "problem")["code"], "waiting")

    def test_the_first_player_leaves_and_the_other_takes_over(self):
        h = self.host()
        a, _ = self.phone("Ada")
        a.until(lambda m: m["t"] == "room")
        b, _ = self.phone("Bo")
        a.say(t="leave")
        self.assertEqual(a.until(lambda m: m["t"] == "gone")["why"], "left")
        self.assertTrue(b.until(lambda m: m["t"] == "room" and m["leader"] and m["team"] == 0))
        h.until(lambda m: m["t"] == "room" and m["players"][1] is None)

    def test_only_the_host_starts_and_sets_things(self):
        h, a, b, _, _ = self.pair()
        for what in ("start", "pause", "resume", "end", "over", "lobby", "swap", "remove", "free", "code", "info", "address", "controls", "audio", "map", "seed", "difficulty", "quality", "to", "room", "started", 7, None):
            a.say(t=what, team=1, view="all", mode="pvn", controls={"side": "right"})
            self.assertEqual(a.until(lambda m: m["t"] == "refused")["text"], "Only the host can do that.", what)
        a.say(t="h")
        b.say(t="ready", on=False)
        r = h.until(lambda m: m["t"] == "room" and not m["players"][1]["ready"])
        self.assertEqual((r["stage"], r["mode"], r["players"][0]["ready"]), ("lobby", "pvp", True))


class MatchTests(Base):
    def test_inputs_carry_the_seat_of_the_cookie_not_what_the_phone_claims(self):
        h, a, b, _, _ = self.match()
        b.say(t="a", id="1", k="stance", v=1, team=0, seat=0, source="host")
        m = h.until(lambda m: m["t"] == "input")
        self.assertEqual((m["team"], m["m"]), (1, {"t": "a", "id": "1", "k": "stance", "v": 1}))
        a.say(t="c", n=1, p=1, s=[0, 1], f=0)
        self.assertEqual(h.until(lambda m: m["t"] == "input")["team"], 0)

    def test_each_phone_gets_only_its_own_pictures(self):
        h, a, b, _, _ = self.match()
        for i in range(5):
            h.text('s0{"t":"s","for":"green","i":%d}' % i)
            h.text('s1{"t":"s","for":"red","i":%d}' % i)
        h.say(t="to", team=0, m={"t": "note", "text": "green only"})
        h.say(t="to", team=1, m={"t": "note", "text": "last"})
        seen = []
        b.until(lambda m: seen.append(m) or m["t"] == "note")
        self.assertEqual({m.get("for") for m in seen if m["t"] == "s"} - {"red"}, set())
        self.assertNotIn("green only", json.dumps(seen))
        a.until(lambda m: m.get("text") == "green only")

    def test_in_a_match_the_lobby_is_closed(self):
        h, a, _, _, _ = self.match()
        for m in ({"t": "mode", "mode": "pvn"}, {"t": "ready", "on": False}, {"t": "leave"}):
            a.say(**m)
            self.assertEqual(a.until(lambda m: m["t"] == "refused")["text"], "Not during a match.")
        for m in ({"t": "swap"}, {"t": "remove", "team": 0}, {"t": "info", "view": "all"}, {"t": "start"}):
            h.say(**m)
            h.until(lambda m: m["t"] == "problem")
        self.assertEqual(self.join("Cy")[1]["error"], "full")

    def test_a_lost_connection_returns_to_the_same_seat(self):
        h, a, b, ca, cb = self.match()
        b.close()
        self.assertEqual(h.until(lambda m: m["t"] == "online"), {"t": "online", "team": 1, "on": False})
        self.assertFalse(a.until(lambda m: m["t"] == "room" and not m["players"][1]["online"])["players"][1]["online"])
        r, data = self.http("GET", "/hello", headers={"Cookie": cb, "Origin": None})
        self.assertTrue(json.loads(data)["seated"])
        self.assertEqual(self.join("Other name", cookie=cb)[0], 200)   # joining again changes nothing: the seat is already there
        b2 = self.link(cb)
        self.assertEqual(h.until(lambda m: m["t"] == "online"), {"t": "online", "team": 1, "on": True})
        r = b2.until(lambda m: m["t"] == "room")
        self.assertEqual((r["team"], r["stage"], r["players"][1]["name"]), (1, "match", "Bo"))

    def test_the_newest_of_two_tabs_counts(self):
        h, a, _, ca, _ = self.match()
        a2 = self.link(ca)
        self.assertEqual(a.until(lambda m: m["t"] == "gone")["why"], "elsewhere")
        a2.until(lambda m: m["t"] == "room")
        a2.say(t="c", n=1, p=1, s=None, f=0)
        self.assertEqual(h.until(lambda m: m["t"] == "input")["team"], 0)
        self.assertTrue(self.srv.phones.room.seats[0].online)

    def test_after_a_minute_the_seat_can_go_to_a_new_phone(self):
        h, a, b, _, cb = self.match()
        old = self.code
        h.say(t="free", team=1)
        self.assertEqual(h.until(lambda m: m["t"] == "problem")["code"], "away")   # she is there
        b.close()
        h.until(lambda m: m["t"] == "online" and not m["on"])
        self.clock.extra += 58
        h.say(t="free", team=1)
        self.assertEqual(h.until(lambda m: m["t"] == "problem")["code"], "away")   # too early
        self.clock.extra += 3
        h.say(t="free", team=1)
        r = h.until(lambda m: m["t"] == "room" and m["players"][1] is None)
        self.assertNotEqual(r["code"], old)
        self.code = r["code"]
        gone = self.link(cb)
        self.assertEqual(gone.until(lambda m: m["t"] == "gone")["why"], "unknown")
        c, _ = self.phone("Cy")
        self.assertEqual(h.until(lambda m: m["t"] == "online"), {"t": "online", "team": 1, "on": True})
        self.assertEqual(c.until(lambda m: m["t"] == "room")["stage"], "match")
        self.assertEqual(self.join("Di")[1]["error"], "full")

    def test_rematch_keeps_the_seats_and_asks_for_ready_again(self):
        h, a, b, _, _ = self.match()
        h.say(t="over")
        a.until(lambda m: m["t"] == "room" and m["stage"] == "over")
        h.say(t="lobby")
        r = b.until(lambda m: m["t"] == "room" and m["stage"] == "lobby")
        self.assertEqual(([p["name"] for p in r["players"]], [p["ready"] for p in r["players"]], r["mode"]), (["Ada", "Bo"], [False, False], "pvp"))
        for p in (a, b):
            p.say(t="ready", on=True)
        h.until(lambda m: m["t"] == "room" and m["stage"] == "lobby" and m["match"] == 1 and all(p["ready"] for p in m["players"]))
        h.say(t="start")
        self.assertEqual(h.until(lambda m: m["t"] == "started")["match"], 2)

    def test_playing_again_needs_neither_the_lobby_nor_ready_nor_the_code(self):
        h, a, b, ca, _ = self.match()
        h.say(t="again")
        self.assertEqual(h.until(lambda m: m["t"] == "problem")["code"], "stage", "not while one is running")
        h.say(t="over")
        a.until(lambda m: m["t"] == "room" and m["stage"] == "over")
        h.say(t="start")
        self.assertEqual(h.until(lambda m: m["t"] == "problem")["code"], "waiting", "the ordinary start still asks for Ready")
        self.clock.extra += 45 * 60                                    # the code has long expired
        h.say(t="again")
        s = h.until(lambda m: m["t"] == "started")
        self.assertEqual((s["match"], s["mode"], s["names"]), (2, "pvp", ["Ada", "Bo"]))
        for team, p in enumerate((a, b)):
            self.assertEqual(p.until(lambda m: m["t"] == "room" and m["stage"] == "match" and m["match"] == 2)["team"], team)
        h.say(t="over")
        a.until(lambda m: m["t"] == "room" and m["stage"] == "over" and m["match"] == 2)
        a.say(t="ready", on=True)                                      # a phone asks for it
        h.until(lambda m: m["t"] == "room" and m["players"][0]["ready"])
        a.say(t="again")
        self.assertEqual(a.until(lambda m: m["t"] == "refused")["text"], "Only the host can do that.")
        a.close()
        h.until(lambda m: m["t"] == "room" and not m["players"][0]["online"])
        h.say(t="again")
        self.assertEqual(h.until(lambda m: m["t"] == "problem")["code"], "waiting", "not without a player")
        self.link(ca)
        h.until(lambda m: m["t"] == "room" and m["players"][0]["online"])
        h.say(t="again")
        self.assertEqual(h.until(lambda m: m["t"] == "started")["match"], 3)

    def test_when_the_host_page_closes_the_phones_are_told_and_the_way_in_closes(self):
        h, a, b, _, _ = self.match()
        h.close()
        for p in (a, b):
            self.assertEqual(p.until(lambda m: m["t"] == "gone")["why"], "closed")
            self.assertIsNone(p.message())
        for _ in range(100):
            try:
                self.http("GET", "/")
            except OSError:
                break
            time.sleep(0.03)
        else:
            self.fail("the listener is still open")
        self.assertIsNone(self.srv.phones.room)
        self.host()                                                   # and a new room can be opened

    def test_a_silent_phone_is_gone_after_a_few_seconds(self):
        h, a, b, _, _ = self.match()
        stop = threading.Event()

        def talk():
            while not stop.wait(0.2):
                try:
                    a.say(t="h")
                except OSError:
                    return
        threading.Thread(target=talk, daemon=True).start()
        t = time.monotonic()
        self.assertEqual(h.until(lambda m: m["t"] == "online"), {"t": "online", "team": 1, "on": False})
        self.assertLess(time.monotonic() - t, P.SILENCE_S + 1.5)
        stop.set()


class BoundaryTests(Base):
    def test_closed_until_a_lobby_exists(self):
        self.assertIsNone(self.srv.phones.listener)
        self.host()
        self.assertIsNotNone(self.srv.phones.listener)

    def test_only_the_phone_page_and_its_files(self):
        self.host()
        for path in P.FILES:
            r, data = self.http("GET", path, headers={"Origin": None})
            self.assertEqual((r.status, bool(data)), (200, True), path)
            self.assertEqual(r.getheader("X-Content-Type-Options"), "nosniff")
            self.assertIn("default-src 'none'", r.getheader("Content-Security-Policy"))
            self.assertIsNone(r.getheader("Access-Control-Allow-Origin"))
        for path in ("/v1/health", "/v1/stats", "/v1/learning", "/v1/decide", "/v1/match_end", "/phones/host", "/index.html", "/phone.html", "/styles.css", "/js/client/main.js", "/js/client/main.js.map", "/js/engine/match.js", "/js/engine/arena.js", "/js/client/view3d/view3d.js",
                     "/assets/audio/manifest.json", "/assets/models/", "/../slai/server.py", "/js/../index.html", "/%2e%2e/README.md", "/js/", "/play/", "/hello/x"):
            r, _ = self.http("GET", path, headers={"Origin": None})
            self.assertEqual(r.status, 404, path)
        for path in ("/v1/decide", "/v1/match_end", "/play", "/", "/hello"):
            self.assertEqual(self.http("POST", path, {})[0].status, 404, path)
        for method in ("PUT", "DELETE", "PATCH", "OPTIONS"):
            self.assertEqual(self.http(method, "/join")[0].status, 405)

    def test_the_list_of_files_is_exactly_what_the_page_loads(self):
        """The import graph of the built page, followed from phone.html."""
        dist = os.path.join(ROOT, "dist")
        with open(os.path.join(dist, "phone.html"), encoding="utf-8") as f:
            page = f.read()
        todo, seen = [os.path.normpath(p) for p in re.findall(r'<script[^>]+src="([^"]+)"', page)], set()
        while todo:
            p = todo.pop()
            if p in seen:
                continue
            seen.add(p)
            with open(os.path.join(dist, p), encoding="utf-8") as f:
                todo += [os.path.normpath(os.path.join(os.path.dirname(p), m)) for m in re.findall(r"""(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]""", f.read())]
        want = {"/" + p.replace(os.sep, "/") for p in seen} | {"/", "/phone.css", "/assets/models/models.json", "/assets/models/models.bin"}
        self.assertFalse({p for p in seen if p.startswith("js/engine/")} - {"js/engine/constants.js", "js/engine/geom.js"}, "no rules and no maps on a phone")
        self.assertEqual(set(P.FILES), want)

    def test_host_and_origin(self):
        self.host()
        me = f"127.0.0.1:{self.port}"
        for bad in ("evil.example", f"evil.example:{self.port}", "127.0.0.1", f"localhost:{self.port}", ""):
            self.assertEqual(self.http("GET", "/", headers={"Host": bad, "Origin": None})[0].status, 421, bad)
        for bad in (None, "null", "http://evil.example", f"https://{me}", f"http://{me}.evil.example", f"http://127.0.0.1:{self.main}"):
            self.assertEqual(self.http("POST", "/join", {"code": self.code, "name": "x"}, {"Origin": bad})[0].status, 403, bad)
        cookie = self.join()[2]
        for kw in ({"origin": "http://evil.example"}, {"headers": {"Origin": None}}, {"origin": "null"}):
            self.assertEqual(self.link(cookie, **kw).status, 403, kw)
        self.assertEqual(self.link(cookie, host_header="evil.example", origin="http://evil.example").status, 421)

    def test_cookie(self):
        self.host()
        cookie = self.join()[2]
        for part in ("HttpOnly", "SameSite=Strict", "Path=/"):
            self.assertIn(part, self.cookie_line)
        key = cookie.split("=")[1]
        self.assertGreaterEqual(len(key), 43)
        self.assertNotIn(key, repr(self.srv.phones.room))             # only its hash is kept
        for bad in ("", "gangup_seat=", "gangup_seat=" + "A" * 43, "gangup_seat=" + self.srv.phones.room.seats[0].key, "x" * 3000):
            c = self.link(bad)
            self.assertEqual(c.until(lambda m: m["t"] == "gone")["why"], "unknown")
            self.assertIsNone(c.message())

    def test_requests_that_are_too_large_wrong_or_too_many(self):
        self.host()
        self.assertEqual(self.http("POST", "/join", "x" * 5000, raw=True)[0].status, 413)
        self.assertEqual(self.http("POST", "/join", "{oops", raw=True)[0].status, 400)
        self.assertEqual(self.http("POST", "/join", "[" * 1500, raw=True)[0].status, 400)
        self.assertEqual(self.http("POST", "/join", {}, {"Content-Type": "text/plain"})[0].status, 415)
        for body in ([], 5, None, {"code": {}, "name": []}):
            self.assertEqual(self.http("POST", "/join", json.dumps(body), raw=True)[0].status, 400)
        many = [self.http("GET", "/hello", headers={"Origin": None})[0].status for _ in range(260)]
        self.assertIn(429, many)

    def test_a_phone_that_floods_or_sends_nonsense_is_cut_off(self):
        h, a, b, ca, _ = self.match()
        a.text('{"t":"c","x":"' + "y" * 3000 + '"}')
        self.assertIsNone(a.message() if a.closed else next((None for _ in iter(a.message, None)), None))
        self.assertEqual(a.closed, 1009)
        for bad in ("nonsense", "[]", '{"no":1}', '"t"', "[" * 1900):
            c = self.link(ca)
            c.until(lambda m: m["t"] == "room")
            c.text(bad)
            for _ in iter(c.message, None):
                pass
            self.assertEqual(c.closed, 1008, bad)
        c = self.link(ca)
        c.until(lambda m: m["t"] == "room")
        try:
            for i in range(2000):
                c.say(t="c", n=i, p=1, s=None, f=0)
        except OSError:
            pass
        b.say(t="a", id="still-here", k="reload")
        h.until(lambda m: m["t"] == "input" and m["m"].get("id") == "still-here", tries=3000)
        for _ in range(100):
            if not self.srv.phones.room.seats[0].online:
                break
            time.sleep(0.02)
        self.assertFalse(self.srv.phones.room.seats[0].online)

    def test_connections_are_limited(self):
        self.host()
        many = [Client(self.port, "/hello", headers={"Upgrade": None, "Connection": "keep-alive"}) for _ in range(P.CONNECTIONS_PER_ADDRESS + 6)]
        self.open += many
        self.assertGreaterEqual(sum(1 for c in many if c.status == 0), 5)

    def test_the_host_connection_is_only_for_the_games_own_page(self):
        for kw in ({"origin": "http://evil.example"}, {"headers": {"Origin": None}}, {"origin": f"http://127.0.0.1:{self.main + 1}"}, {"host_header": f"evil.example:{self.main}"}):
            c = Client(self.main, "/phones/host", **kw)
            self.open.append(c)
            self.assertEqual(c.status, 403, kw)
        self.assertIsNone(self.srv.phones.room)
        self.host()
        second = Client(self.main, "/phones/host")
        self.open.append(second)
        self.assertEqual(second.until(lambda m: m["t"] == "problem")["code"], "busy")
        self.assertIsNone(second.message())
        self.assertIsNotNone(self.srv.phones.room)

    def test_only_private_addresses(self):
        for good in ("10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.1.5", "169.254.3.4", "100.64.0.9"):
            self.assertTrue(P.on_private_network(good), good)
        for bad in ("8.8.8.8", "172.32.0.1", "192.169.0.1", "127.0.0.1", "0.0.0.0", "::1", "2001:db8::1", "x"):
            self.assertFalse(P.on_private_network(bad), bad)
        real, P._interfaces = P._interfaces, lambda: [("Wi-Fi", "192.168.1.5"), ("eth", "8.8.4.4"), ("vEthernet (WSL)", "172.20.0.1"), ("lo", "127.0.0.1")]
        try:
            self.assertEqual([(a["address"], a["virtual"]) for a in P.lan_addresses() if a["name"]], [("192.168.1.5", False), ("172.20.0.1", True)])
        finally:
            P._interfaces = real

    def test_no_network_is_said_clearly(self):
        self.srv.phones.addresses = lambda: []
        h = Client(self.main, "/phones/host")
        self.open.append(h)
        self.assertIn("no local network", h.until(lambda m: m["t"] == "problem")["text"])

    def test_it_can_be_switched_off(self):
        srv = serve("127.0.0.1", 0, quiet=True, adaptive=os.path.join(self.tmp.name, "b.json"), phones={"off": True})
        threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        c = Client(srv.server_address[1], "/phones/host")
        self.assertEqual(c.status, 404)
        c.close()
        srv.shutdown()
        srv.server_close()


if __name__ == "__main__":
    unittest.main()

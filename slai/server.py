"""SLAI HTTP service (stdlib only) — also serves the built game so a single command runs everything.

  python3 -m slai.server --port 8765            # serves ./dist and the SLAI API
Endpoints:
  GET  /v1/health      liveness + policy info
  GET  /v1/stats       observability snapshot
  POST /v1/decide      {observation, feedback?} -> {schema, generation, actions, meta}
  GET  /phones/host    WebSocket of the host page for playing with phones (slai/phones.py); the phones use a second listener of their own
  POST /v1/match_end   {seed, team, winner, episode?} -> post-match learning step (idempotent per episode)
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

from . import __version__, ws
from .orchestrator import Orchestrator
from .phones import DEFAULT_PORT, HOST_MESSAGE, Phones
from .policy import DEFAULT_WEIGHTS
from .schema import SchemaError

MAX_BODY = 4 * 1024 * 1024
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def make_handler(orch: Orchestrator, dist_dir: str, quiet: bool, phones: Phones | None = None):
    lock = threading.Lock()  # one decision at a time keeps per-match state simple and replays reproducible

    class Handler(BaseHTTPRequestHandler):
        server_version = f"SLAI/{__version__}"

        def log_message(self, fmt, *args):  # noqa: A003
            if not quiet:
                sys.stderr.write("[slai] " + fmt % args + "\n")

        def _cors(self) -> None:
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "content-type")
            self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")

        def _json(self, code: int, body: dict) -> None:
            data = json.dumps(body, separators=(",", ":"), default=str).encode("utf-8")  # real agents may return numpy/tensor scalars
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self._cors()
            self.end_headers()
            self.wfile.write(data)

        def do_OPTIONS(self):  # noqa: N802
            self.send_response(204)
            self._cors()
            self.end_headers()

        def do_GET(self):  # noqa: N802
            path = urlparse(self.path).path
            if path == "/v1/health":
                return self._json(200, {"ok": True, "service": __version__, "policy": orch.policy.version, "trained": orch.policy.trained,
                                        "agents": orch.agents_summary()})
            if path == "/v1/stats":
                return self._json(200, orch.stats())
            if path == "/v1/learning":
                return self._json(200, orch.learner.status())
            if path == "/phones/host":
                return self._phones_host()
            return self._static(path)

        def _phones_host(self) -> None:
            """Only the game's own page on this computer: any website could otherwise open this address from the host's browser."""
            port = self.server.server_address[1]
            host = (self.headers.get("Host") or "").lower()
            if phones is None:
                return self._json(404, {"error": "phones are switched off"})
            if self.client_address[0] not in ("127.0.0.1", "::1") or host not in {f"{n}:{port}" for n in ("127.0.0.1", "localhost", "[::1]")} or self.headers.get("Origin") != f"http://{host}":
                return self._json(403, {"error": "only for the game's own page on this computer"})
            try:
                link = ws.upgrade(self, max_message=HOST_MESSAGE)
            except ws.Refused:
                return self._json(400, {"error": "a WebSocket is needed here"})
            phones.host(link)
            link.finish()

        def do_POST(self):  # noqa: N802
            path = urlparse(self.path).path
            try:
                n = int(self.headers.get("Content-Length", "0"))
                if n <= 0 or n > MAX_BODY:
                    return self._json(413 if n > MAX_BODY else 400, {"error": "bad body size"})
                body = json.loads(self.rfile.read(n))
            except (ValueError, json.JSONDecodeError):
                return self._json(400, {"error": "invalid json"})
            if path == "/v1/decide":
                try:
                    asked = time.perf_counter()
                    with lock:
                        resp = orch.decide(body.get("observation"), body.get("feedback"), time.perf_counter() - asked)
                    return self._json(200, resp)
                except SchemaError as e:
                    return self._json(400, {"error": f"schema: {e}"})
                except Exception as e:  # noqa: BLE001
                    orch.observability.note_error()
                    return self._json(500, {"error": f"{type(e).__name__}: {e}"})
            if path == "/v1/match_end":
                try:
                    with lock:
                        if body.get("winner") not in (None, 0, 1):
                            raise ValueError("winner")
                        ep = body.get("episode")
                        if ep is not None and not (isinstance(ep, str) and 0 < len(ep) <= 64):
                            raise ValueError("episode")
                        out = orch.match_end(int(body["seed"]), int(body["team"]), body.get("winner"), ep, bool(body.get("truncated", False)))
                    return self._json(200, out)
                except (KeyError, ValueError, TypeError):
                    return self._json(400, {"error": "need seed, team, winner (and optionally a string episode of at most 64 characters)"})
            return self._json(404, {"error": "not found"})

        def _static(self, path: str) -> None:
            rel = "index.html" if path in ("", "/") else path.lstrip("/")
            full = os.path.normpath(os.path.join(dist_dir, rel))
            if not full.startswith(os.path.abspath(dist_dir)) or not os.path.isfile(full):  # no path traversal
                return self._json(404, {"error": "not found", "hint": "run `npm run build` to create dist/"})
            ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
            if full.endswith(".js"):
                ctype = "text/javascript"
            with open(full, "rb") as f:
                data = f.read()
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(data)

    return Handler


def _abs(p: str | None) -> str | None:
    return os.path.abspath(p) if p else p


DEFAULT_PLAN = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "plan.json")


def serve(host: str = "127.0.0.1", port: int = 8765, dist_dir: str | None = None, weights: str = DEFAULT_WEIGHTS,
          telemetry: str | None = None, quiet: bool = False, adaptive: str | None = None, agents: str = "lite", strict: bool = False,
          budgets: dict | None = None, slai_root: str | None = None, safety_enforcing: bool = False, enabled=None,
          learning: str = "off", learning_dir: str | None = None, learning_opts: dict | None = None,
          knowledge_db: str | None = None, plan: str | None = None, phones: dict | None = None) -> ThreadingHTTPServer:
    """``phones``: options of slai.phones.Phones (port, addresses ...); ``{"off": True}`` leaves playing with phones out."""
    # resolve every path first: loading the real agents changes the working directory to the SLAI repository root
    dist = os.path.abspath(dist_dir or os.path.join(ROOT, "dist"))
    weights, telemetry, adaptive = _abs(weights), _abs(telemetry), _abs(adaptive)
    orch = Orchestrator(weights_path=weights, adaptive_path=adaptive, telemetry_path=telemetry, agents=agents, strict=strict,
                        budgets=budgets, slai_root=slai_root, safety_enforcing=safety_enforcing, enabled=enabled,
                        learning=learning, learning_dir=_abs(learning_dir) if learning != "off" else None, learning_opts=learning_opts,
                        knowledge_db=_abs(knowledge_db), plan=_abs(plan))
    options = dict(phones or {})
    room = None if options.pop("off", False) else Phones(dist, quiet=quiet, **options)
    srv = ThreadingHTTPServer((host, port), make_handler(orch, dist, quiet, room))
    srv.phones = room  # type: ignore[attr-defined]
    srv.orchestrator = orch  # type: ignore[attr-defined]
    return srv


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description="GangUP SLAI service + game host")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--dist", default=None, help="built game directory (default ./dist)")
    ap.add_argument("--weights", default=DEFAULT_WEIGHTS)
    ap.add_argument("--telemetry", default=None, help="append decision telemetry (JSONL) to this file")
    ap.add_argument("--quiet", action="store_true")
    ap.add_argument("--agents", choices=("real", "lite"), default="real",
                    help="real = the actual SLAI agents from <SLAI>/src/agents (default); lite = the self-contained stdlib agents in slai/agents")
    ap.add_argument("--strict-agents", action="store_true", help="refuse to start unless all nine real agents load")
    ap.add_argument("--slai-root", default=None, help="SLAI repository root (default: auto-detect, or $SLAI_ROOT)")
    ap.add_argument("--budget", action="append", default=[], metavar="AGENT=MS",
                    help="per-call time cap for a real agent, e.g. --budget safety=400 (defaults: perception 150, knowledge 80, planning 120, collaborative 250, safety 250)")
    ap.add_argument("--only", default=None, metavar="A,B", help="load only these real agents (perception,learning,knowledge,planning,collaborative,safety,evaluation,observability); the rest use the built-in fallback")
    ap.add_argument("--learning", choices=("off", "evaluate", "train"), default="off",
                    help="persistent policy learning via SLAI external learning: train = sample + learn from finished games, evaluate = frozen "
                         "restored policy (greedy, never trains), off = imitation policy only (default)")
    ap.add_argument("--learning-dir", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "policy"),
                    help="state directory of the learner (checkpoints per head and schema, episodes.jsonl ledger)")
    ap.add_argument("--knowledge-db", default=None, metavar="FILE",
                    help="SQLite file of the tactics knowledge repository used by the real KnowledgeAgent path (default slai/data/state/knowledge.sqlite)")
    ap.add_argument("--plan", default=DEFAULT_PLAN, metavar="FILE", help="team plan parameters (default: slai/data/plan.json); used only when the file says it was promoted")
    ap.add_argument("--no-plan", action="store_true", help="order the squads one by one, without the team plan (the policy before the plan)")
    ap.add_argument("--adaptive", default=None, help="opponent-bias profile file (default slai/data/adaptive.json); benchmarks point it at a scratch file")
    ap.add_argument("--learning-hyper", default=None, metavar="JSON",
                    help='learner hyperparameters, e.g. \'{"temperature": 4, "learning_rate": 0.3}\' (see slai/learner.py DEFAULT_HYPER)')
    ap.add_argument("--learning-batch", type=int, default=4, help="finished episodes per optimizer step (train mode)")
    ap.add_argument("--learning-shaping", type=float, default=0.3, help="weight of the potential-based shaping reward (0 = outcome only)")
    ap.add_argument("--learning-seed", type=int, default=0, help="seed of the exploration sampler")
    ap.add_argument("--phone-port", type=int, default=DEFAULT_PORT, help=f"port phones connect to while a lobby or match with phones is open (default {DEFAULT_PORT}; another one is used when it is taken)")
    ap.add_argument("--no-phones", action="store_true", help="switch playing with phones off")
    ap.add_argument("--safety-enforce", action="store_true", help="let a 'block' verdict of the real SafetyAgent hold fire (default: verdicts are recorded, never enforced)")
    ap.add_argument("--safety-advisory", action="store_true", help="(default, kept for compatibility) record the real SafetyAgent's verdict, never block on it")
    args = ap.parse_args(argv)
    budgets: dict = {}
    for item in args.budget:
        k, _, v = item.partition("=")
        budgets[k.strip()] = float(v)
    try:
        srv = serve(args.host, args.port, args.dist, args.weights, args.telemetry, args.quiet, args.adaptive, args.agents, args.strict_agents,
                    budgets, args.slai_root, args.safety_enforce and not args.safety_advisory, [x.strip() for x in args.only.split(',')] if args.only else None,
                    args.learning, args.learning_dir,
                    {"hyper": json.loads(args.learning_hyper) if args.learning_hyper else None, "min_episodes": args.learning_batch,
                     "max_episodes": max(args.learning_batch, 8), "shaping": args.learning_shaping, "seed": args.learning_seed},
                    args.knowledge_db, None if args.no_plan else args.plan, {"off": True} if args.no_phones else {"port": args.phone_port})
    except RuntimeError as e:
        sys.exit(f"[slai] {e}")
    o = srv.orchestrator  # type: ignore[attr-defined]
    ag = o.agents_summary()
    print(f"GangUP + SLAI {__version__} on http://{args.host}:{args.port}/  (policy: {o.policy.version}, trained={o.policy.trained})")
    if ag["mode"] == "real":
        print(f"  real SLAI agents: {ag['ready']}/{ag['total']} loaded" + (f"  - NOT loaded (stages use the built-in fallback): {', '.join(ag['missing'])}" if ag["missing"] else ""))
        print("  details: GET /v1/stats -> realAgents      diagnose: python -m slai.bridge")
    else:
        print("  agents: built-in (lite). Use --agents real for the SLAI framework agents.")
    try:  # a service stopped by `kill` (SIGTERM) shuts down as cleanly as on Ctrl+C: pending learning is flushed and checkpointed
        import signal
        signal.signal(signal.SIGTERM, lambda *_: (_ for _ in ()).throw(KeyboardInterrupt()))
    except (ValueError, AttributeError):  # not the main thread / platform without SIGTERM
        pass
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nshutting down")
        if srv.phones is not None:  # type: ignore[attr-defined]
            srv.phones.close()  # type: ignore[attr-defined]
        srv.server_close()
        o.close()


if __name__ == "__main__":
    main()

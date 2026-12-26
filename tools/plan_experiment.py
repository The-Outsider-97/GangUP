"""Compare two versions of the team plan (or the plan with the player without it, or with the scripted baseline) in real engine matches, and promote the better one.

Every seed is played from both sides on the same map (``--map all`` takes the maps in turn); the matches of one seed are one observation. A candidate is written to
``slai/data/plan.json`` only with ``--write`` and only when the lower end of the 95% interval is above one half; the Evaluation Agent recomputes the result from the raw
matches where SLAI can load it.

  python tools/plan_experiment.py --candidate '{"go_n": 30}' --against '{}'         a change against the defaults of slai/plan.py
  python tools/plan_experiment.py --against none --seeds 24                          the shipped plan against the player without a plan
  python tools/plan_experiment.py --against scripted --seeds 24 --agents real        with the real SLAI agents
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from learning_lib import ROOT, Service, paired_diff, play, score  # noqa: E402

PLAN = os.path.join(ROOT, "slai", "data", "plan.json")


def service(port: int, params: dict | None, tmp: str, agents: str = "lite") -> Service:
    extra: tuple = ("--no-plan",)
    if params is not None:
        path = os.path.join(tmp, f"plan-{port}.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"params": params, "promoted": True}, f)
        extra = ("--plan", path)
    return Service(port, "off", None, os.path.join(tmp, f"adaptive-{port}.json"), agents=agents, extra=extra)


def recheck(rows: list[tuple[int, float]], root: str) -> dict:
    """SLAI's Evaluation Agent on the raw matches: loss of the candidate against loss of the other side."""
    try:
        sys.path.insert(0, ROOT)
        from slai.bridge import locate
        os.chdir(locate.activate(locate.find_root(root or None)))
        from src.agents.agent_factory import AgentFactory  # type: ignore
        from src.agents.collaborative.shared_memory import SharedMemory  # type: ignore
        agent = AgentFactory().create("evaluation", shared_memory=SharedMemory())
        loss = lambda f: sum((1.0 - f(s)) ** 2 for _, s in rows) / len(rows)  # noqa: E731
        out = agent.evaluate_independently([{"block": str(seed), "reference": 1.0, "candidate": s, "baseline": 1.0 - s} for seed, s in rows], profile="control",
                                           claims={"candidate_error": loss(lambda s: s), "baseline_error": loss(lambda s: 1.0 - s), "cases": len(rows)})
        report = (out if "report" in out else out["result"])["report"]
        return {"verdict": report["verdict"], "errorRatio": report["metrics"]["error_ratio"], "errorRatioInterval": report["metrics"]["error_ratio_interval"]}
    except Exception as e:  # noqa: BLE001
        return {"verdict": f"not available ({type(e).__name__}: {str(e)[:100]})"}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--candidate", default=None, help="plan parameters as JSON (default: slai/data/plan.json)")
    ap.add_argument("--against", default="none", help="'none' (squads ordered one by one), 'scripted', or plan parameters as JSON")
    ap.add_argument("--seeds", type=int, default=24)
    ap.add_argument("--seed0", type=int, default=50000)
    ap.add_argument("--map", default="all")
    ap.add_argument("--agents", choices=("lite", "real"), default="lite")
    ap.add_argument("--port", type=int, default=19400)
    ap.add_argument("--slai-root", default=os.environ.get("SLAI_ROOT", ""))
    ap.add_argument("--write", action="store_true")
    args = ap.parse_args()
    if args.candidate is None:
        with open(PLAN, encoding="utf-8") as f:
            params = json.load(f)["params"]
    else:
        params = json.loads(args.candidate)
    rows: list[tuple[int, float]] = []
    with tempfile.TemporaryDirectory() as tmp:
        out = os.path.join(tmp, "games.jsonl")
        a = service(args.port, params, tmp, args.agents)
        b = None if args.against == "scripted" else service(args.port + 1, None if args.against == "none" else json.loads(args.against), tmp, args.agents)
        try:
            for team in (0, 1):
                if b is None:
                    games = play("slai", args.seeds, args.seed0, a.url, out, max_sec=600, learn=False, slai_team=team, game_map=args.map)
                    rows += [(g["seed"], score(g, g["slaiTeam"])) for g in games]
                else:
                    games = play("selfplay", args.seeds, args.seed0, urls=(a.url, b.url) if team == 0 else (b.url, a.url), out=out, max_sec=600, learn=False, game_map=args.map)
                    rows += [(g["seed"], score(g, team)) for g in games]
        finally:
            a.stop()
            if b:
                b.stop()
    seeds: dict[int, list[float]] = {}
    for seed, s in rows:
        seeds.setdefault(seed, []).append(s)
    d = paired_diff({k: 0.5 for k in seeds}, {k: sum(v) / len(v) for k, v in seeds.items()})
    mean, low, high = 0.5 + d["mean"], 0.5 + d["ci95"][0], 0.5 + d["ci95"][1]
    report = {"candidate": params, "against": args.against, "matches": len(rows), "score": round(mean, 3), "interval95": [round(low, 3), round(high, 3)], "recheck": recheck(rows, args.slai_root)}
    print(json.dumps(report, indent=1))
    if args.write:
        if low > 0.5:
            with open(PLAN, "w", encoding="utf-8") as f:
                json.dump({"params": params, "promoted": True, "evidence": report}, f, indent=1)
            print("written to slai/data/plan.json")
        else:
            print("not written: not shown to be stronger")
    return 0


if __name__ == "__main__":
    sys.exit(main())

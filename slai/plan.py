"""The team's plan: one goal for all squads and the Main, held over many decisions, with steps, abort conditions and replanning triggers.

The objectives of ``policy.py`` are chosen squad by squad, every decision anew; nothing in them makes the squads act *together*, and what they send out arrives piece by
piece. The plan does it in turns:

``hold``      the Main keeps its ground with every squad around it; attackers meet the whole team, and the waves add up
``assault``   the strike force (all squads but the guard) goes out as one body, everybody on the same target; the Main and the guard stay
``strike``    the enemy Main is in reach of the force: everything on it
``recall``    the force has shrunk, or the Main is in danger: come back; the next assault waits until the team has grown again

A goal is kept until one of its triggers fires (the ``why`` words in :meth:`TeamPlanner.update`). The plan only gives orders a person could give from the same view: it
reads the authorised observation and what the team saw earlier in the match, never the engine. What it orders goes through the same resolver rules, safety check and engine
validation as every other order. A squad out of ammunition still withdraws and a Main in danger still retreats, whatever the plan says.

``data/plan.json`` holds the numbers in use. A file is used only while it says it passed the promotion test (docs/LEARNING_EVALUATION.md, ``tools/plan_experiment.py``).
"""
from __future__ import annotations

import json
import math
import os
from dataclasses import dataclass, field

from .geometry import clamp, dist, nearest_free

GOALS = ("hold", "assault", "strike", "recall")
STEPS = {"hold": ("keep every squad around the Main", "let the waves add up"), "assault": ("send the strike force as one body", "fix the nearest enemy", "press it with every squad"),
         "strike": ("everyone on the enemy Main", "finish it"), "recall": ("bring the force back to the Main", "grow again")}
# name -> (value, low, high): the tunable part of the plan
PARAMS: dict[str, tuple[float, float, float]] = {
    "go_n": (14.0, 6.0, 40.0),               # soldiers in the team at which the force leaves
    "stop_n": (6.0, 1.0, 20.0),              # soldiers in the force below which it is recalled
    "guard": (1.0, 0.0, 3.0),                # squads that stay with the Main (the smallest ones)
    "spacing": (4.0, 1.0, 10.0),             # metres between squads abreast
    "ahead": (3.0, 0.0, 10.0),               # metres in front of the Main at which the squads at home stand
    "hold_x": (6.0, 0.0, 20.0),              # metres in front of the spawn line where the Main waits
    "standoff": (5.0, 2.0, 12.0),            # metres from the target at which the force stops
    "strike_range": (20.0, 8.0, 40.0),       # the enemy Main within this distance of the force is struck at
    # what the other stages may change; 0 = the stage has no say (see "What each stage adds" in docs/LEARNING_EVALUATION.md)
    "raid_n": (0.0, 0.0, 20.0),              # reasoning: this many enemies near the Main while the force is away recall it
    "wait": (0.0, 0.0, 1.0),                 # prediction: no assault starts while the enemy is this likely to come to us
    "lesson": (0.0, 0.0, 10.0),              # adaptation: soldiers added to go_n after an assault that failed (fades, see LESSON_KEEP)
    # the crate also brings soldiers and health (rules version 3); 0 = only for ammunition
    "fetch_hp": (0.0, 0.0, 1.0),             # the Main fetches it when its health is below this share
    "fetch_n": (0.0, 0.0, 51.0),             # ... or the team has fewer soldiers than this
    "fetch_min": (40.0, 0.0, 40.0),          # from home only with at least this many soldiers around it; once the force has passed the crate it is covered
}
LESSON_KEEP = 0.5                             # share of the lesson that is left after the next assault
LESSON_MAX = 12.0


@dataclass
class Plan:
    goal: str = "hold"
    since: int = 0
    reason: str = "start"
    changes: int = 0
    last_seen: dict | None = None             # where the enemy was last seen: {"x", "y", "tick", "main"}
    lesson: float = 0.0                       # extra soldiers the next assault waits for
    struck: bool = False                      # whether this assault reached the enemy Main
    history: list = field(default_factory=list)


def check_params(raw: dict) -> dict[str, float]:
    out = {}
    for k, v in raw.items():
        if k not in PARAMS:
            raise ValueError(f"unknown plan parameter {k!r}")
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or not PARAMS[k][1] <= v <= PARAMS[k][2]:
            raise ValueError(f"plan parameter {k} must be in [{PARAMS[k][1]}, {PARAMS[k][2]}]")
        out[k] = float(v)
    return out


def load_params(path: str) -> dict[str, float] | None:
    """The parameters of a plan file, or ``None`` when it is missing or did not pass the promotion test: then the squads are ordered one by one."""
    if not os.path.isfile(path):
        return None
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    return check_params(doc["params"]) if doc.get("promoted") is True else None


class TeamPlanner:
    def __init__(self, params: dict[str, float] | None = None) -> None:
        self.params = {**{k: v[0] for k, v in PARAMS.items()}, **check_params(params or {})}
        self.live: dict = {}                  # (episode, team) -> Plan: the two teams of a match never share one

    def forget(self, key: tuple) -> None:
        self.live.pop(key, None)

    def split(self, obs: dict) -> tuple[list, list]:
        """(the strike force, the guard). Squads out of ammunition are in neither: the resolver sends them to refill."""
        squads = sorted((sq for sq in obs["squads"] if sq["members"] and sq["avgAmmo"] >= 3), key=lambda q: (-len(q["members"]), q["slot"]))
        n = int(round(self.params["guard"]))
        return (squads[:len(squads) - n], squads[len(squads) - n:]) if len(squads) > n else ([], squads)

    @staticmethod
    def middle(squads: list) -> dict | None:
        n = sum(len(q["members"]) for q in squads)
        return {"x": sum(q["centroid"]["x"] * len(q["members"]) for q in squads) / n, "y": sum(q["centroid"]["y"] * len(q["members"]) for q in squads) / n} if n else None

    # ------------------------------------------------------------------ the goal
    def update(self, key: tuple, obs: dict, sit: dict, conflicts: tuple[str, ...] = (), closing: float = 0.0) -> Plan:
        """``conflicts``: what the reasoning stage found wrong with being away (``inference.py``); ``closing``: the forecast that the enemy comes nearer (``forecast.py``)."""
        p, tick, plan = self.params, obs["tick"], self.live.get(key)
        if plan is None:
            while len(self.live) >= 64:
                self.live.pop(next(iter(self.live)))
            plan = self.live[key] = Plan(since=tick)
        em = sit["enemy_main"]
        seen = em or sit["nearest"] or sit["lk_nearest"]
        if seen:
            plan.last_seen = {"x": seen["x"], "y": seen["y"], "tick": tick, "main": bool(em)}
        elif plan.last_seen and tick - plan.last_seen["tick"] > 60 * 20:
            plan.last_seen = None
        force, _ = self.split(obs)
        size, out = sum(len(q["members"]) for q in force), plan.goal in ("assault", "strike")
        want, why = plan.goal, ""
        if out:
            if sit["danger"]:
                want, why = "recall", "the Main is in danger"
            elif conflicts:
                want, why = "recall", conflicts[0]
            elif size < p["stop_n"]:
                want, why = "recall", "the force has shrunk"
            else:
                reach = em is not None and dist(em, self.middle(force)) < p["strike_range"]
                want, why = ("strike", "the enemy Main is in reach") if reach else ("assault", "the enemy Main is out of reach")
        elif sit["own_n"] >= p["go_n"] + plan.lesson and force and not sit["danger"] and not conflicts and not (p["wait"] and closing >= p["wait"]):
            want, why = "assault", "strong enough to go"
        elif plan.goal == "recall" and (mid := self.middle(force)) is not None and dist(mid, sit["me"]) < 12:
            want, why = "hold", "the force is back"
        if want != plan.goal:
            if want == "recall" and p["lesson"]:
                plan.lesson = 0.0 if plan.struck else min(LESSON_MAX, plan.lesson * LESSON_KEEP + p["lesson"])
            plan.struck = want == "strike" or (plan.struck and want == "assault" and out)
            plan.history = [*plan.history[-7:], {"tick": tick, "from": plan.goal, "to": want, "why": why}]
            plan.goal, plan.since, plan.reason, plan.changes = want, tick, why, plan.changes + 1
        return plan

    # ------------------------------------------------------------------ the orders
    def orders(self, plan: Plan, obs: dict, sit: dict) -> tuple[dict, dict | None]:
        """``(squad slot -> {objective, doctrine, formation, dest, target}, the Main's goal or None)``. ``None`` / absent: the policy decides."""
        p, me, d, t = self.params, sit["me"], sit["dir"], obs["terrain"]
        force, guard = self.split(obs)
        away = plan.goal in ("assault", "strike") and bool(force)
        out: dict = {}

        def point(x: float, y: float) -> dict:
            fx, fy = nearest_free(t, clamp(x, 2.0, t["width"] - 2.0), clamp(y, 2.0, t["height"] - 2.0), 0.8)
            return {"x": round(fx, 2), "y": round(fy, 2)}

        def abreast(i: int) -> float:
            return ((i + 1) // 2) * (1 if i % 2 else -1) * p["spacing"]

        near = [e for e in sit["vis_soldiers"] if dist(e, me) < 20]
        intruder = min(near, key=lambda e: (dist(e, me), e["id"])) if near else None
        for i, sq in enumerate(guard if away else force + guard):
            out[sq["slot"]] = {"objective": "ProtectMain", "doctrine": "Defend", "formation": "Line", "dest": point(me["x"] + d * p["ahead"], me["y"] + abreast(i)), "target": intruder}
        if away:
            mid = self.middle(force)
            target = sit["enemy_main"] if plan.goal == "strike" else min(sit["vis_soldiers"], key=lambda e: (dist(e, mid) + e["hp"] * 0.1, e["id"]), default=None)
            aim = target or (plan.last_seen if plan.last_seen and dist(plan.last_seen, mid) > 3 else None) or {"x": t["width"] / 2 + d * t["width"] * 0.42, "y": t["height"] / 2}
            dx, dy = aim["x"] - mid["x"], aim["y"] - mid["y"]
            length = math.hypot(dx, dy) or 1.0
            ux, uy = dx / length, dy / length
            for i, sq in enumerate(force):
                side = abreast(i)
                out[sq["slot"]] = {"objective": "PressTarget", "doctrine": "Press", "formation": "Line",
                                   "dest": point(aim["x"] - ux * p["standoff"] - uy * side, aim["y"] - uy * p["standoff"] + ux * side), "target": target}
        if any(dist(e, me) <= 16 for e in obs["enemies"]["visible"]):
            return out, None                 # the policy's own rules for engaging, retreating and resupplying hold in a fight
        return out, {"kind": "HoldNear", "dest": point((0 if d == 1 else t["width"]) + d * (8 + p["hold_x"]), t["height"] / 2), "target": None}

    def view(self, plan: Plan) -> dict:
        return {"goal": plan.goal, "steps": list(STEPS[plan.goal]), "since": plan.since, "why": plan.reason, "changes": plan.changes, "waitsFor": round(self.params["go_n"] + plan.lesson)}

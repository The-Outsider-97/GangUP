"""Orchestrator: routes only the agents a decision needs, bounds latency, isolates failures (GDD 12.2, 12.3).

Pipeline:  Perception -> Learning(observe) -> Knowledge? -> Planning -> Collaborative? -> Resolve -> Safety -> Evaluation
If an agent fails or the budget is nearly spent, the optional stages are skipped and the deterministic scripted policy
fills any gap, so a response is always produced and is always legal.
"""
from __future__ import annotations

import time

from . import __version__
from .agents import Context
from .agents.collaborative import CollaborativeAgent
from .agents.evaluation import EvaluationAgent
from .agents.knowledge import KnowledgeAgent
from .agents.learning import LearningAgent
from .agents.observability import ObservabilityAgent
from .agents.perception import PerceptionAgent
from .agents.planning import PlanningAgent
from .agents.safety import SafetyAgent
from .learner import TacticalLearner
from .forecast import IntentForecaster
from .geometry import dist
from .inference import conclude, conflicts, facts
from .plan import Plan, TeamPlanner, load_params
from .policy import DEFAULT_WEIGHTS, TacticalDecisionPolicy
from .resolver import main_actions, ordered_actions, squad_actions
from .schema import episode_key, make_action, make_response, validate_observation
from .scripted import crate_wanted, scripted_main_objective, scripted_squad_objective, scripted_stance


class Orchestrator:
    """``agents="lite"``  : the self-contained agents in ``slai/agents`` (stdlib only; used by tests and when SLAI is not installed).
    ``agents="real"``  : the actual SLAI agents from ``<SLAI>/src/agents`` through ``slai.bridge`` (GDD 12.2). A real agent that cannot
                         be loaded, is too slow or fails is bypassed for that stage and reported in ``meta.stages`` / ``/v1/health``;
                         ``strict=True`` refuses to start unless all nine load."""

    def __init__(self, weights_path: str = DEFAULT_WEIGHTS, adaptive_path: str | None = None, telemetry_path: str | None = None,
                 tactics_path: str | None = None, agents: str = "lite", host=None, strict: bool = False, budgets: dict | None = None,
                 slai_root: str | None = None, safety_enforcing: bool = False, log=None, enabled=None,
                 learning: str = "off", learning_dir: str | None = None, learner: TacticalLearner | None = None,
                 learning_opts: dict | None = None, knowledge_db: str | None = None, plan: str | dict | None = None) -> None:
        if agents not in ("lite", "real"):
            raise ValueError("agents must be 'lite' or 'real'")
        self.mode = agents
        self.host = None
        self.warm_ms: dict = {}
        self.policy = TacticalDecisionPolicy.load(weights_path)
        self.forecasts: dict = {}  # (episode, team) -> IntentForecaster
        self.predict = None  # request -> (distribution or None, how it went): the Prediction Agent, in real mode
        self.seats: dict = {}  # match -> the teams SLAI has decided for: with both, it plays itself
        # The team plan (plan.py): None = the squads are ordered one by one as before; a path or a dict of parameters = one coordinated plan
        params = load_params(plan) if isinstance(plan, str) else plan
        self.planner = None if params is None else TeamPlanner(params)
        # Persistent policy learning through SLAI's external-learning service (off = imitation policy only, as before)
        self.learner = learner or TacticalLearner(learning, learning_dir, slai_root, log=log, **(learning_opts or {}))
        if agents == "real":
            from .bridge import adapters as A
            from .bridge.host import RealAgentHost
            from .bridge import GANGUP_AGENT_CONFIG

            self.host = host or RealAgentHost(root=slai_root, agent_config=GANGUP_AGENT_CONFIG, log=log, enabled=enabled)
            if not self.host.started:
                self.host.start()
            if strict and self.host.missing():
                bad = {n: self.host.slots[n].error for n in self.host.missing()}
                raise RuntimeError("strict mode: these real SLAI agents are unavailable: " + "; ".join(f"{n}: {e}" for n, e in bad.items()))
            caps = dict(budgets or {})
            h = self.host
            self.perception = A.RealPerception(h, caps)
            self.knowledge = A.RealKnowledge(h, tactics_path, caps, knowledge_db)
            self.learning = A.RealLearning(h, adaptive_path, caps)
            self.planning = A.RealPlanning(h, self.policy, caps, self.learner)
            self.collaborative = A.RealCollaborative(h, caps)
            self.safety = A.RealSafety(h, caps, enforcing=safety_enforcing)
            self.evaluation = A.RealEvaluation(h, caps)
            self.observability = A.RealObservability(h, telemetry_path, caps)
            if "prediction" in h.enabled:
                self.predict = A.predictor(h, caps)
            self.warm_up()
        else:
            self.perception = PerceptionAgent()
            self.knowledge = KnowledgeAgent(tactics_path)
            self.learning = LearningAgent(adaptive_path)
            self.planning = PlanningAgent(self.policy, self.learner)
            self.collaborative = CollaborativeAgent()
            self.safety = SafetyAgent()
            self.evaluation = EvaluationAgent()
            self.observability = ObservabilityAgent(telemetry_path)

    def warm_up(self) -> dict:
        """Real agents initialise lazily (first inference, first validation ...): run those first calls now, in parallel, so no
        game decision pays for them. Returns {stage: milliseconds or None}; failures stay visible on the slot (error / trace)."""
        import threading

        jobs = {"collaborative": self.collaborative.warm, "knowledge": self.knowledge.warm, "planning": self.planning.warm,
                "perception": self.perception.warm, "safety": self.safety.warm}
        out: dict = {}

        def go(name: str, fn) -> None:
            t0 = time.perf_counter()
            try:
                ok = fn()
            except Exception:  # noqa: BLE001
                ok = None
            out[name] = round((time.perf_counter() - t0) * 1000.0) if ok not in (None, False) else None

        threads = [threading.Thread(target=go, args=(n, f), daemon=True) for n, f in jobs.items() if self.host.usable(n) or n == "knowledge"]  # the tactics repository does not need the KnowledgeAgent instance
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=150.0)
        self.warm_ms = out
        if self.host.log:
            for n, ms in out.items():
                self.host.log(f"  warm {n:<13} {'ready' if ms is not None else 'FAILED (will use the built-in stage)'}{f' in {ms} ms' if ms is not None else ''}")
        return out

    # ------------------------------------------------------------------ main entry
    def decide(self, obs: dict, feedback: list | None = None, waited_s: float = 0.0) -> dict:
        """``waited_s``: how long the request queued behind another decision; the client's deadline has been running all that time."""
        validate_observation(obs)  # raises SchemaError for malformed input
        t0 = time.perf_counter()
        budget_s = max(0.05, max(0.05, min(5.0, obs["budget"].get("deadlineMs", 400) / 1000.0)) * 0.8 - waited_s)
        ctx = Context(obs=obs, deadline=time.monotonic() + budget_s)
        ctx.flags["waited_ms"] = waited_s * 1000.0
        self.seats.setdefault(obs.get("episode") or obs["seed"], set()).add(obs["team"])
        while len(self.seats) > 64:
            self.seats.pop(next(iter(self.seats)))
        ctx.flags["feedback"] = list(feedback or [])[:64]
        ran: list = []

        def run(agent, optional: bool = False) -> bool:
            if optional and ctx.time_left() < budget_s * 0.3:
                ctx.notes.append(f"skipped {agent.name}: budget")
                return False
            ok = agent.safe_run(ctx)
            ran.append(agent.name)
            return ok

        if not run(self.perception):
            return self._emergency(obs, ctx, t0)
        sit = ctx.situation

        run(self.learning)  # cheap; also yields bias
        needs_knowledge = sit["visible_count"] > 0 or sit["hp_frac"] < 0.5 or sit["pickup"] is not None or sit["lk_nearest"] is not None
        if needs_knowledge:
            run(self.knowledge, optional=True)

        planned = run(self.planning)
        if not planned or not ctx.objectives and any(sq["members"] for sq in obs["squads"]):
            self._scripted_objectives(ctx)  # documented deterministic fallback
            ctx.flags["fallback"] = True

        needs_collab = any(sq["members"] for sq in obs["squads"]) or len(sit["pool"]) >= 2
        if needs_collab:
            if not run(self.collaborative, optional=True):
                ctx.flags.setdefault("lanes", {})
                ctx.flags.setdefault("standoff", {})

        if self.planner is not None and obs["own"]["main"].get("alive", True):
            self._follow_plan(ctx)
        self._compose(ctx)
        run(self.safety)
        run(self.evaluation)
        self.learning.note_usage(obs, ctx.objectives, ctx.main_objective)

        total_ms = (time.perf_counter() - t0) * 1000.0
        self.observability.record(ctx, total_ms)
        meta = {
            "policy": f"tdp-{self.policy.version}" if self.policy.trained and not ctx.flags.get("fallback") else "scripted-fallback",
            "service": __version__,
            "decisionId": f"{obs.get('episode') or obs['seed']}:{obs['team']}:{obs['tick']}:{obs['generation']}",
            "agents": ran,
            "latencyMs": round(total_ms, 2),
            "objectives": {str(k): v for k, v in ctx.objectives.items()},
            "mainObjective": ctx.main_objective,
            "stance": ctx.stance,
            "tags": ctx.flags.get("tags", []),
            "tactics": [t["id"] for t in ctx.knowledge],
            "confidence": round(ctx.flags.get("policy_conf", ctx.confidence), 3),
            "overrides": ctx.flags.get("overrides", 0),
            "rejectedBySafety": len(ctx.flags.get("rejected", [])),
            "errors": ctx.errors,
            "fallback": bool(ctx.flags.get("fallback")),
            "notes": ctx.notes[:8],
            "mode": self.mode,
            "stages": ctx.flags.get("stages", {}),
        }
        for k_meta, k_flag in (("scene", "scene"), ("plans", "plans"), ("plan", "plan"), ("htnMasked", "htn_masked"), ("safetyVerdict", "safety_real"), ("learner", "learned")):
            if k_flag in ctx.flags:
                meta[k_meta] = ctx.flags[k_flag]
        return make_response(obs, ctx.actions, meta)

    # ------------------------------------------------------------------ helpers
    def _scripted_objectives(self, ctx: Context) -> None:
        obs, sit = ctx.obs, ctx.situation
        ctx.stance = scripted_stance(sit)
        for sq in obs["squads"]:
            if sq["members"]:
                ctx.objectives[sq["slot"]] = scripted_squad_objective(obs, sit, sq)
        ctx.main_objective = scripted_main_objective(obs, sit)

    def _follow_plan(self, ctx: Context) -> None:
        obs, sit = ctx.obs, ctx.situation
        key, raid_n = episode_key(obs), self.planner.params["raid_n"]
        before = self.planner.live.get(key) or Plan()
        found = conclude(facts(obs, sit, before, self.planner.middle(self.planner.split(obs)[0]), raid_n or 6.0))
        plan = self.planner.update(key, obs, sit, conflicts(found) if raid_n else (), self._foresee(ctx, key))
        orders, goal = self.planner.orders(plan, obs, sit)
        ctx.flags["orders"], ctx.flags["plan"] = orders, {**self.planner.view(plan), "concluded": sorted(found.values()), "forecast": self.forecasts[key].view()}
        for slot, order in orders.items():
            ctx.objectives[slot] = order["objective"]
        how = self._fetch(plan.goal, obs, sit) if goal is not None else None      # goal is None while enemies are near the Main: then nobody goes shopping
        if how:
            ctx.flags["plan"]["fetch"] = how
        if how == "behind":
            ctx.main_objective = "Resupply"                                       # it sprints: the way is covered
        elif how == "together":
            goal = {"kind": "MoveTo", "dest": dict(sit["pickup"]), "target": None}   # at a walk: the squads keep in front of their Main
        if goal is not None and ctx.main_objective not in ("Retreat", "Resupply"):
            ctx.main_objective, ctx.flags["mainOrder"] = "MoveTo", goal

    def _fetch(self, plan_goal: str, obs: dict, sit: dict) -> str | None:
        """How the Main goes for the crate now, or None. ``behind``: the force has passed the crate and covers it. ``together``: the team is at home and strong enough to go along.
        Alone or with a few the Main would meet the enemy's squads in the middle (docs/LEARNING_EVALUATION.md, "Fetching the crate")."""
        p, me, crate = self.planner.params, sit["me"], sit["pickup"]
        if sit["danger"] or not crate_wanted(obs, sit, p["fetch_hp"], p["fetch_n"]) or dist(crate, me) > 45:
            return None
        if plan_goal in ("assault", "strike"):
            mid = self.planner.middle(self.planner.split(obs)[0])
            clear = not any(dist(e, crate) < 20 for e in [*obs["enemies"]["visible"], *obs["enemies"]["lastKnown"]])
            return "behind" if mid and clear and sit["dir"] * (mid["x"] - crate["x"]) > 4 else None
        near = sum(1 for s in obs["own"]["soldiers"] if dist(s, me) < 14)
        return "together" if plan_goal == "hold" and near >= p["fetch_min"] else None

    def _foresee(self, ctx: Context, key: tuple) -> float:
        """The enemy group's next move, by the Prediction Agent where there is one; scored in the same call."""
        while len(self.forecasts) >= 64 and key not in self.forecasts:
            self.forecasts.pop(next(iter(self.forecasts)))
        forecaster = self.forecasts.setdefault(key, IntentForecaster())
        forecaster.update(ctx.obs, self.predict)
        if self.host is not None and "prediction" in self.host.enabled:
            ctx.flags.setdefault("stages", {})["prediction"] = forecaster.how
        return forecaster.closing()

    def _compose(self, ctx: Context) -> None:
        """Resolve objectives into concrete commands (appended after any squad-organisation actions)."""
        obs, sit = ctx.obs, ctx.situation
        if not obs["own"]["main"].get("alive", True):
            return
        if ctx.stance != obs["own"]["stance"]:
            ctx.actions.insert(0, make_action("SetStance", obs, stance=ctx.stance))
        lanes = ctx.flags.get("lanes", {})
        standoff = ctx.flags.get("standoff", {})
        for sq in obs["squads"]:
            obj = ctx.objectives.get(sq["slot"])
            order = ctx.flags.get("orders", {}).get(sq["slot"])
            if order and sq["members"]:
                ctx.actions.extend(ordered_actions(obs, sq, order))
            elif obj and sq["members"]:
                ctx.actions.extend(squad_actions(obs, sit, sq, obj, lanes.get(sq["slot"]), standoff.get(sq["slot"], 6.0)))
        ctx.actions.extend(main_actions(obs, sit, ctx.main_objective, ctx.flags.get("mainOrder")))

    def _emergency(self, obs: dict, ctx: Context, t0: float) -> dict:
        """Perception itself failed: hold everything and say so. The engine keeps the last legal orders."""
        self.observability.note_error()
        meta = {"policy": "emergency-hold", "service": __version__, "decisionId": f"{obs.get('episode') or obs['seed']}:{obs['team']}:{obs['tick']}:{obs['generation']}", "fallback": True, "errors": ctx.errors, "agents": [], "latencyMs": round((time.perf_counter() - t0) * 1000, 2)}
        return make_response(obs, [], meta)

    def match_end(self, seed: int, team: int, winner: int | None, episode: str | None = None, truncated: bool = False) -> dict:
        key = (episode or seed, team)
        self.evaluation.forget(key)
        self.planning.forget(key)
        if self.planner is not None:
            self.planner.forget(key)
            self.forecasts.pop(key, None)
        learned = self.learner.finish(key, winner, truncated) if self.learner.active() else None
        if truncated:  # a game cut off by its time limit has no winner: only the learner accounts for it (never the opponent-bias profile)
            return {"truncated": True, "learner": learned}
        # A match against itself says nothing about an opponent: the persistent opponent biases are left alone. The learner still learns from both sides,
        # as two separate episodes with opposite results.
        mirror = len(self.seats.get(episode or seed, ())) == 2
        out = self.learning.update_from_match(seed, team, winner, episode=episode, apply_bias=not self.learner.active() and not mirror)
        out["selfPlay"] = mirror
        if learned is not None:
            out["learner"] = learned
        return out

    def stats(self) -> dict:
        s = self.observability.snapshot()
        s["policy"] = {"version": self.policy.version, "trained": self.policy.trained, "meta": self.policy.meta}
        s["evaluation"] = self.evaluation.report()
        s["adaptive"] = {k: self.learning.profile[k] for k in ("matches", "wins", "losses", "draws")}
        s["agentMode"] = self.mode
        s["learning"] = self.learner.status()
        if self.host is not None:
            s["realAgents"] = self.host.status()
            s["realUse"] = {
                "knowledge": self.knowledge.status(),
                "collaborative": {"arbitrations": self.collaborative.arbitrations, "attackVetoes": self.collaborative.vetoes},
                "safety": {"reviews": self.safety.reviews, "blocks": self.safety.blocks, "cacheHits": self.safety.cache_hits, "mode": self.safety.mode, "dispatched": self.safety.dispatched, "last": self.safety.last},
                "learning": {**self.learning.counters(), "lastGuidance": self.learning.last_guidance},
            }
            s["ladder"] = self.ladder()
        return s

    def ladder(self) -> dict:
        """Per real agent: initialized -> healthy -> called -> executed (from the host) -> contributed -> persisted (from the adapters).
        Each rung is a separate fact; a stage that fell back to the built-in logic never shows ``contributed`` from the real agent."""
        if self.host is None:
            return {}
        k, c, s, l = self.knowledge, self.collaborative, self.safety, self.learning
        contrib = {  # what the real agent's answer did to a decision (None: it feeds telemetry only)
            "knowledge": k.used, "collaborative": c.arbitrations + c.vetoes, "safety": s.reviews,
            "planning": getattr(self.planning, "masked_total", None), "perception": None, "learning": None, "evaluation": None, "observability": None,
            "prediction": None}
        persisted = {"knowledge": bool(k.store and (st := k.store.status()).get("opened") and st.get("recordsSeededThisRun", 0) + st.get("recordsUnchanged", 0) > 0), "learning": l.persisted > 0}
        out = {}
        for n, v in self.host.status()["agents"].items():
            lad = dict(v["ladder"])
            lad["contributed"] = None if contrib.get(n) is None else contrib[n] > 0
            lad["persisted"] = persisted.get(n)
            if n == "knowledge" and k.store is not None:
                # Tactics are stored in and retrieved from SLAI's authorised repository, not through the KnowledgeAgent instance: the
                # rungs below describe the repository; the instance's own call count stays visible as ``agentInstanceCalled``.
                st = k.store.status()
                lad.update({"agentInstanceCalled": lad["called"], "path": "assurance.KnowledgeRepository", "called": st.get("searches", 0) + st.get("errors", 0) > 0,
                            "executed": st.get("searches", 0) > 0, "healthy": bool(st.get("opened")) and not st.get("lastError")})
            lad["role"] = "decision" if n in ("knowledge", "planning", "collaborative") else "advisory" if n in ("safety", "prediction") else "telemetry"
            out[n] = lad
        return out

    def close(self) -> None:
        if self.learner.active():
            self.learner.flush()
        if self.host is not None:
            self.host.close()

    def agents_summary(self) -> dict:
        if self.host is None:
            return {"mode": "lite", "ready": 0, "total": 0, "missing": []}
        return {"mode": "real", "ready": self.host.ready_count(), "total": len(self.host.enabled), "missing": self.host.missing()}

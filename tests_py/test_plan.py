"""The team plan, what reasoning and prediction may do to it, and that nothing is shared between the two teams of a match."""
from __future__ import annotations

import json
import os
import tempfile
import unittest

from slai import inference as I
from slai.agents.perception import build_situation
from slai.forecast import INTENTS, MIN_SCORED, STEP, IntentForecaster, request
from slai.geometry import nearest_free
from slai.orchestrator import Orchestrator
from slai.plan import PARAMS, Plan, TeamPlanner, check_params, load_params
from slai.schema import COMMANDS, episode_key

from .helpers import make_obs

E, T = ("e", 1), 600


def army(n: int, squad_n: int = 6, **kw) -> dict:
    squads = {i + 1: squad_n for i in range(n // squad_n)}
    return make_obs(squads=squads, unassigned=n - sum(squads.values()), **kw)


class Goals(unittest.TestCase):
    def step(self, planner: TeamPlanner, obs: dict, **kw) -> Plan:
        return planner.update(E, obs, build_situation(obs), **kw)

    def test_it_waits_until_the_team_is_strong_goes_and_comes_back(self):
        planner = TeamPlanner({"go_n": 18, "stop_n": 8})
        self.assertEqual(self.step(planner, army(12)).goal, "hold")
        plan = self.step(planner, army(18))
        self.assertEqual((plan.goal, plan.reason), ("assault", "strong enough to go"))
        self.assertEqual(self.step(planner, army(12, 4)).goal, "assault", "fewer than go_n does not end an assault")
        plan = self.step(planner, army(8, 4))
        self.assertEqual((plan.goal, plan.reason), ("recall", "the force has shrunk"))
        self.assertEqual([h["to"] for h in plan.history], ["assault", "recall"])

    def test_the_enemy_main_in_reach_becomes_the_target_of_the_force(self):
        planner = TeamPlanner({"go_n": 12})
        probe = army(18)
        mid = planner.middle(planner.split(probe)[0])
        obs = army(18, enemies=[{"x": mid["x"] - 8, "y": mid["y"], "kind": "main", "hp": 60.0}, {"x": mid["x"] - 5, "y": mid["y"]}])
        self.step(planner, obs)
        plan = self.step(planner, obs)
        self.assertEqual(plan.goal, "strike")
        orders, _ = planner.orders(plan, obs, build_situation(obs))
        main = next(e["id"] for e in obs["enemies"]["visible"] if e["kind"] == "main")
        away = [o for o in orders.values() if o["objective"] == "PressTarget"]
        self.assertEqual({o["target"]["id"] for o in away}, {main})
        self.assertEqual(len(away), len(orders) - 1, "the guard stays")

    def test_a_conflict_recalls_the_force_and_keeps_it_home(self):
        planner = TeamPlanner({"go_n": 12})
        self.step(planner, army(18))
        plan = self.step(planner, army(18), conflicts=("raid",))
        self.assertEqual((plan.goal, plan.reason), ("recall", "raid"))
        self.assertNotIn(self.step(planner, army(18), conflicts=("raid",)).goal, ("assault", "strike"))

    def test_a_failed_assault_teaches_patience_that_fades_and_a_new_match_starts_afresh(self):
        planner = TeamPlanner({"go_n": 12, "stop_n": 8, "lesson": 4})
        self.step(planner, army(18))
        self.assertEqual(self.step(planner, army(8, 4)).lesson, 4.0)
        self.assertNotEqual(self.step(planner, army(15, 5)).goal, "assault")
        self.assertEqual(self.step(planner, army(18)).goal, "assault")
        self.assertEqual(self.step(planner, army(8, 4)).lesson, 6.0)
        planner.forget(E)
        self.assertEqual(self.step(planner, army(5)).lesson, 0.0)

    def test_an_expected_attack_is_met_at_home_only_when_the_parameter_says_so(self):
        self.assertEqual(self.step(TeamPlanner({"go_n": 12, "wait": 0.6}), army(18), closing=0.7).goal, "hold")
        self.assertEqual(self.step(TeamPlanner({"go_n": 12}), army(18), closing=0.7).goal, "assault")

    def test_the_teams_of_a_match_have_separate_plans(self):
        planner = TeamPlanner({"go_n": 12})
        obs = army(18)
        planner.update(("m", 0), obs, build_situation(obs))
        few = army(5)
        self.assertEqual(planner.update(("m", 1), few, build_situation(few)).goal, "hold")
        self.assertEqual(planner.live[("m", 0)].goal, "assault")


class Files(unittest.TestCase):
    def test_only_a_promoted_file_is_used_and_a_bad_one_is_an_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "plan.json")
            self.assertIsNone(load_params(path))
            for promoted, expected in ((False, None), (True, {"go_n": 20.0})):
                with open(path, "w", encoding="utf-8") as f:
                    json.dump({"params": {"go_n": 20}, "promoted": promoted}, f)
                self.assertEqual(load_params(path), expected)
        for bad in ({"nope": 1}, {"go_n": 1000}, {"go_n": True}, {"go_n": float("nan")}):
            with self.assertRaises(ValueError):
                check_params(bad)

    def test_the_shipped_file_is_valid(self):
        path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "slai", "data", "plan.json")
        params = load_params(path)
        self.assertIsNotNone(params)
        self.assertLessEqual(set(params), set(PARAMS))


class Conclusions(unittest.TestCase):
    def test_a_raid_calls_the_force_back_but_a_race_does_not(self):
        me = make_obs()["own"]["main"]
        raid = [{"x": me["x"] - 10, "y": me["y"] - 4 + i} for i in range(8)]
        obs = army(18, enemies=raid)
        away = Plan(goal="assault")
        found = I.conclude(I.facts(obs, build_situation(obs), away, {"x": 30.0, "y": 30.0}, 6))
        self.assertEqual(len(I.conflicts(found)), 1)
        obs = army(18, enemies=[*raid, {"x": 28.0, "y": 30.0, "kind": "main", "hp": 50.0}])
        found = I.conclude(I.facts(obs, build_situation(obs), away, {"x": 30.0, "y": 30.0}, 6))
        self.assertIn("trade", found)
        self.assertEqual(I.conflicts(found), ())
        self.assertEqual(I.conflicts(I.conclude(I.facts(obs, build_situation(obs), Plan(), None, 6))), (), "at home there is nothing to call back")


class Forecasts(unittest.TestCase):
    def feed(self, f: IntentForecaster, moves, ask):
        me = make_obs()["own"]["main"]
        x = me["x"] - 60
        for i, dx in enumerate(moves):
            x += dx
            f.update(make_obs(enemies=[{"x": x, "y": me["y"]}], tick=T + i * STEP), ask)

    def test_it_reads_the_enemys_movement_and_the_agent_earns_its_say(self):
        moves, step = [0] + [2, 2, 2, 0, 0, 0] * 6, {"i": 6}
        words = {2: "close", 0: "hold"}

        def oracle(_):
            step["i"] += 1
            nxt = words[moves[min(step["i"], len(moves) - 1)]]
            return {s: 0.96 if s == nxt else 0.02 for s in INTENTS}, "real"

        good = IntentForecaster()
        self.feed(good, moves, oracle)
        self.assertEqual(list(good.history)[:6], ["close"] * 3 + ["hold"] * 3)
        self.assertGreaterEqual(len(good.losses["agent"]), MIN_SCORED)
        self.assertTrue(good.trusted())
        bad = IntentForecaster()
        self.feed(bad, moves, lambda _: ({"close": 0.01, "hold": 0.01, "away": 0.98}, "real"))
        self.assertFalse(bad.trusted())
        self.assertEqual(bad.closing(), 0.0)

    def test_without_the_agent_nothing_is_claimed(self):
        f = IntentForecaster()
        self.feed(f, [0] + [2] * 30, None)
        self.assertEqual((f.closing(), len(f.losses["agent"]), f.how), (0.0, 0, "off (agent unavailable)"))

    def test_the_request_is_a_valid_distribution(self):
        r = request(["close", "hold", "close", "close"])["payload"]["model"]["parameters"]
        for row in r["transition"] + r["emission"]:
            self.assertAlmostEqual(sum(row), 1.0)


class Fairness(unittest.TestCase):
    def test_a_point_inside_cover_is_moved_to_mirrored_places_for_the_two_teams(self):
        t = make_obs()["terrain"]
        for o in t["obstacles"]:
            for fx in (0.2, 0.5, 0.9):
                x, y = o["x0"] + fx * (o["x1"] - o["x0"]), (o["y0"] + o["y1"]) / 2
                a, b = nearest_free(t, x, y, 0.8), nearest_free(t, t["width"] - x, y, 0.8)
                self.assertAlmostEqual(a[0], t["width"] - b[0], 2)
                self.assertAlmostEqual(a[1], b[1], 2)


class InThePipeline(unittest.TestCase):
    def test_orders_are_legal_and_the_plan_is_reported(self):
        with tempfile.TemporaryDirectory() as tmp:
            o = Orchestrator(adaptive_path=os.path.join(tmp, "a.json"), plan={"go_n": 12})
            for n, enemies in ((6, []), (18, []), (18, [{"x": 60.0, "y": 30.0}]), (8, [{"x": 60.0, "y": 30.0}])):
                obs = army(n, 4, enemies=enemies)
                r = o.decide(obs)
                self.assertEqual(r["meta"]["errors"], {})
                self.assertIn(r["meta"]["plan"]["goal"], ("hold", "assault", "strike", "recall"))
                self.assertLessEqual(len(r["actions"]), obs["budget"]["maxActions"])
                visible = {e["id"] for e in obs["enemies"]["visible"]}
                for a in r["actions"]:
                    self.assertIn(a["command"], COMMANDS)
                    if (a.get("target") or {}).get("id") is not None:
                        self.assertIn(a["target"]["id"], visible)

    def test_the_main_fetches_the_crate_only_when_the_way_is_covered(self):
        def goal(params, *, crate=True, n=30, phase="hold", force_x=40.0, enemies=None, pickup=True, **kw):
            with tempfile.TemporaryDirectory() as tmp:
                orch = Orchestrator(adaptive_path=os.path.join(tmp, "a.json"), plan=params)
                obs = army(n, enemies=enemies, pickup={"x": 50, "y": 30} if pickup else None, main_xy=(80.0, 30.0), **kw)
                if crate:
                    obs["resources"]["crate"] = {"soldiers": [1, 3], "restore": [0.2, 0.35]}
                if phase != "hold":                                   # Red attacks towards x = 0: a force at 40 m has passed the crate at 50 m
                    for sq in obs["squads"]:
                        if sq["members"]:
                            sq["centroid"] = {"x": force_x, "y": 30.0}
                    orch.planner.live[episode_key(obs)] = Plan(goal=phase, since=0)
                r = orch.decide(obs)
                self.assertEqual(r["meta"]["errors"], {})
                orch.close()
                a = next(a for a in r["actions"] if a["command"] == "MainGoal")
                return a["goal"], a["destination"]["x"]
        on = {"go_n": 26, "fetch_hp": 0.9, "fetch_n": 40}
        away = {"n": 24, "phase": "assault"}
        self.assertEqual(goal(on, **away)[0], "Resupply", "short of soldiers, and the force stands between the crate and the enemy")
        self.assertEqual(goal({**on, "fetch_n": 0}, main_hp=60.0, **away)[0], "Resupply", "hurt")
        self.assertNotEqual(goal({**on, "fetch_n": 0}, **away)[0], "Resupply", "well")
        self.assertNotEqual(goal(on, **{**away, "force_x": 60.0})[0], "Resupply", "the force has not passed the crate")
        self.assertNotEqual(goal(on, enemies=[{"x": 45, "y": 30}], **away)[0], "Resupply", "an enemy at the crate")
        self.assertNotEqual(goal(on, pickup=False, **away)[0], "Resupply")
        self.assertNotEqual(goal(on, crate=False, **away)[0], "Resupply", "older rules: only for ammunition")
        self.assertNotEqual(goal({"go_n": 26}, main_hp=60.0, **away)[0], "Resupply", "a plan without these numbers behaves as before")
        self.assertNotEqual(goal(on, n=12, main_hp=60.0), ("MoveTo", 50.0), "never alone from home")
        self.assertEqual(goal({**on, "fetch_min": 10}, n=18), ("MoveTo", 50.0), "all together, where the plan allows it")

    def test_a_match_against_itself_moves_no_opponent_bias(self):
        with tempfile.TemporaryDirectory() as tmp:
            o = Orchestrator(adaptive_path=os.path.join(tmp, "a.json"), plan={})
            before = json.dumps(o.learning.profile.get("bias"), sort_keys=True)
            for team in (0, 1):
                o.decide({**make_obs(team=team, squads={1: 6}), "episode": "self"})
            self.assertTrue(o.match_end(42, 0, 0, "self")["selfPlay"])
            self.assertTrue(o.match_end(42, 1, 0, "self")["selfPlay"])
            self.assertEqual(json.dumps(o.learning.profile.get("bias"), sort_keys=True), before)
            sides = o.stats()["sides"]
            self.assertEqual((sides["green"]["decisions"], sides["red"]["decisions"]), (1, 1))


if __name__ == "__main__":
    unittest.main()

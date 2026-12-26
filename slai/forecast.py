"""What the visible enemy group will do in the next seconds: close on our Main, hold, or withdraw.

The Prediction Agent estimates it (a chain over the last observations); a plain frequency count and the last movement are scored on the same moments. The forecast may
influence a decision only while it has been the most accurate of the three in this match (:meth:`IntentForecaster.trusted`), and only through the plan's ``wait`` parameter.

Where the enemy will *be* is not forecast: over 1 and 2 seconds a Kalman filter was less accurate than assuming the unit stays where it is (docs/LEARNING_EVALUATION.md).
"""
from __future__ import annotations

import math
import time
from collections import deque
from typing import Any, Callable

from .geometry import dist

INTENTS = ("close", "hold", "away")
STEP = 60                      # ticks between two readings (1 s)
MOVED = 1.0                    # metres nearer or farther within a step that count as closing or withdrawing
KEEP, WINDOW, MIN_HISTORY, MIN_SCORED, MARGIN = 60, 40, 6, 12, 0.02


def request(history: list[str]) -> dict[str, Any]:
    """The Prediction Agent's task: the next intent, from the order of the earlier ones (add-one-half smoothing; the chain comes from this match alone)."""
    k, index = len(INTENTS), {s: i for i, s in enumerate(INTENTS)}
    counts = [[0.5] * k for _ in range(k)]
    for a, b in zip(history, history[1:]):
        counts[index[a]][index[b]] += 1.0
    chain = [[c / sum(row) for c in row] for row in counts]
    chain = [[*row[:-1], 1.0 - sum(row[:-1])] for row in chain]
    slip = 0.01
    origin = time.time() - len(history)
    return {"operation": "predict", "payload": {
        "target": {"target_id": "enemy-intent", "type": "categorical", "categories": list(INTENTS)}, "horizon": {"steps": 1, "step_seconds": 1},
        "data": {"observations": [{"observed_at": origin + i, "value": s} for i, s in enumerate(history)]},
        "model": {"id": "hmm", "parameters": {"initial": [1.0 / k] * k, "transition": chain,
                                              "emission": [[1.0 - slip * (k - 1) if i == j else slip for j in range(k)] for i in range(k)]}}}}


class IntentForecaster:
    """One per match and team: the two sides of a match never share one."""

    def __init__(self) -> None:
        self.seen: dict | None = None            # the last reading: {"tick", "enemies": id -> distance to our Main}
        self.history: deque[str] = deque(maxlen=KEEP)
        self.losses: dict[str, deque[float]] = {s: deque(maxlen=WINDOW) for s in ("agent", "frequency", "last")}
        self.pending: dict[str, dict[str, float]] = {}
        self.how = "not asked yet"

    def _read(self, obs: dict) -> str | None:
        me, now = obs["own"]["main"], {e["id"]: dist(e, obs["own"]["main"]) for e in obs["enemies"]["visible"]}
        before, tick = self.seen, obs["tick"]
        if before is not None and tick - before["tick"] < STEP:
            return None
        self.seen = {"tick": tick, "enemies": now, "x": me["x"], "y": me["y"]}
        if before is None or tick - before["tick"] > 2 * STEP:
            self.pending = {}
            return None
        both = [now[i] - before["enemies"][i] for i in now if i in before["enemies"]]
        if not both:
            self.pending = {}
            return None
        shift = sum(both) / len(both)
        return "close" if shift < -MOVED else "away" if shift > MOVED else "hold"

    def update(self, obs: dict, ask: Callable[[dict], tuple[dict[str, float] | None, str]] | None) -> None:
        intent = self._read(obs)
        if intent is None:
            return
        for source, spread in self.pending.items():
            if "agent" in self.pending:                       # compared on the same moments only
                self.losses[source].append(-math.log(max(1e-6, spread.get(intent, 0.0))))
        self.history.append(intent)
        total = len(self.history) + len(INTENTS)
        self.pending = {"frequency": {s: (self.history.count(s) + 1) / total for s in INTENTS}, "last": {s: 0.7 if s == intent else 0.15 for s in INTENTS}}
        if len(self.history) < MIN_HISTORY or ask is None:
            self.how = "not needed (too little seen)" if ask is not None else "off (agent unavailable)"
            return
        answer, self.how = ask(request(list(self.history)))
        if answer is not None:
            self.pending["agent"] = answer

    def trusted(self) -> bool:
        mean = {s: sum(v) / len(v) if v else math.inf for s, v in self.losses.items()}
        return len(self.losses["agent"]) >= MIN_SCORED and mean["agent"] + MARGIN < min(mean["frequency"], mean["last"])

    def closing(self) -> float:
        """How likely the enemy group is to close on our Main next, or 0 while the forecast has not earned a say."""
        return self.pending.get("agent", {}).get("close", 0.0) if self.trusted() else 0.0

    def view(self) -> dict:
        return {"scored": len(self.losses["agent"]), "loss": {s: round(sum(v) / len(v), 3) if v else None for s, v in self.losses.items()}, "trusted": self.trusted(),
                "next": self.pending.get("agent"), "agent": self.how}

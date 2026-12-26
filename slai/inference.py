"""What the squad policy and the plan do not see by themselves: conclusions about the enemy's intent and about conflicts with the plan.

Written as data (premises -> conclusion), over facts from the authorised observation only. ``plan.PARAMS['raid_n']`` decides whether a conclusion may change the plan.
"""
from __future__ import annotations

from .geometry import dist

INFERENCES: tuple[tuple[str, tuple[str, ...], str], ...] = (
    ("raid", ("force_away", "many_near_main"), "the enemy goes for the Main while the force is away"),
    ("trade", ("force_away", "enemy_main_near_force", "many_near_main"), "a race: both Mains are under attack"),
    ("exposed", ("enemy_main_seen", "few_around_enemy_main"), "the enemy Main is exposed"),
    ("probe", ("few_seen", "none_near_main"), "only a probe: no need to answer it with everything"),
)


def facts(obs: dict, sit: dict, plan, mid: dict | None, raid_n: float = 6.0) -> set[str]:
    me, vis, em = sit["me"], sit["vis_soldiers"], sit["enemy_main"]
    near = sum(1 for e in vis if dist(e, me) <= 22)
    out = {"many_near_main" if near >= max(1.0, raid_n) else "none_near_main" if near == 0 else "some_near_main"}
    if plan.goal in ("assault", "strike"):
        out.add("force_away")
    if em is not None:
        out.add("enemy_main_seen")
        if sum(1 for e in vis if dist(e, em) <= 10) <= 3:
            out.add("few_around_enemy_main")
        if mid is not None and dist(em, mid) <= 20:
            out.add("enemy_main_near_force")
    if 0 < len(vis) <= 3:
        out.add("few_seen")
    return out


def conclude(known: set[str]) -> dict[str, str]:
    """name -> words, for every inference whose premises hold."""
    return {name: words for name, premises, words in INFERENCES if all(p in known for p in premises)}


def conflicts(found: dict[str, str]) -> tuple[str, ...]:
    """Reasons to call the force back. A race is not one: turning round then loses it."""
    return (found["raid"],) if "raid" in found and "trade" not in found else ()

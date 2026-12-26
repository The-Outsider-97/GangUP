# Learning evaluation

## The team plan (December 2026)

**Result.** With the team plan the player beat the player before it in 104 of 104 matches and scored 0.97 against the scripted baseline (104 matches), on six maps and on seeds not used for tuning. SLAI's Evaluation
Agent confirms both from the raw matches. With the nine real SLAI agents it won 24 of 24 against the scripted baseline.

Set beforehand: a version is promoted only if the lower end of the 95 % interval of its score is above 0.5. Score = (wins + half the undecided matches) / matches. Every seed is played from both sides; the
matches of one seed are one observation (bootstrap over seeds). Hard difficulty, 600 s cap, `tools/plan_experiment.py` / `src/tools/headless.ts`.

| Player | Against | Seeds | Matches | Score | 95 % interval |
|---|---|---|---:|---:|---|
| Squad policy alone, before | scripted baseline, Crossroads | 40 | 80 | 0.500 | 0.406 - 0.594 |
| **Team plan** | scripted baseline, all maps | 52000-52051 | 104 | **0.971** | 0.933 - 1.000 |
| **Team plan** | the player before it (`--no-plan`), all maps | 52000-52051 | 104 | **1.000** | 104 of 104 won (Wilson 0.964 - 1) |
| **Team plan** | scripted baseline, all maps | 8000-8023 | 48 | **0.958** | 0.875 - 1.000 |
| **Team plan** | the player before, unchanged code | 8000-8023 | 48 | **1.000** | 48 of 48 won (Wilson 0.926 - 1) |
| **Team plan, nine real agents** | scripted baseline, all maps | 8300-8311 | 24 | **1.000** | 24 of 24 won (Wilson 0.862 - 1) |

Why it works: the scripted baseline and the old policy send their squads out piece by piece. The plan lets the reinforcement waves add up around the Main, meets those attacks with everything, and goes
out only as one mass. A trial that never attacked at all did not lose one of 20 matches (all undecided at 300 s).

### How the numbers in `slai/data/plan.json` were found

Hand-designed variants against each other, 24 matches each. A random search over an earlier design (squads and Main advancing together) gave nothing better than parity and was dropped.

| Change | Score against the version without it | |
|---|---:|---|
| leave at 26 soldiers and recall at 10, instead of 14 and 6 | 0.79 (0.67 - 0.92) | adopted |
| leave at 36, recall at 12 | 0.15 (0.00 - 0.33) | rejected |
| leave at 32, recall at 16 | 0.29 (0.10 - 0.48) | rejected |
| squads 6 m apart instead of 4 | 0.75 (0.63 - 0.88) | adopted |
| no squad stays home | 0.79 (0.67 - 0.92); one stays, retested: 0.29 (0.17 - 0.42) | adopted |
| leave at 22; 8 m apart; stop 7 m from the target | 0.52 each | no difference |

### Rules version 4 (inner ring 6 m, shield bonuses when units touch)

`src/tools/headless.ts --rules 3` and `--rules 4`, all maps in turn, 7-minute cap, hard, built-in agents, nothing retrained. An undecided match counts one half.

| | Version 3 | Version 4 |
|---|---|---|
| Scripted v scripted, 120 matches (seeds 72000-72119): Green / Red / undecided, average length | 52 / 57 / 11, 144 s | 54 / 55 / 11, 139 s |
| SLAI v scripted, 60 matches (seeds 73000-73059): SLAI's score (95 %) | 0.717 (0.620 - 0.814) | 0.775 (0.684 - 0.866) |

No difference that these numbers of matches could show.

### Fetching the crate (rules version 3)

Since the crate also brings soldiers and health, computer players fetch it when they are hurt or short of soldiers. Hard difficulty, all maps, every seed from both sides, built-in agents.

**Scripted player** (`src/tools/crate-experiment.ts`, 30 seeds, 60 matches each, against itself fetching only for ammunition): below 70 % health or 15 soldiers 0.675 (0.578 - 0.772), adopted; 50 % or 8 soldiers 0.567 (0.462 - 0.672);
90 % or 25, and always, 0.675 each.

**SLAI** (`tools/plan_experiment.py`):

| The Main fetches it | Against the plan before | Against the scripted player | |
|---|---:|---:|---|
| never for soldiers or health | - | 0.833 (0.722 - 0.944), 36 matches | the plan before |
| at once, below 90 % health or 26 soldiers | 0.917 (0.833 - 0.979), 48 matches | **0.194** (0.083 - 0.306), 36 matches | rejected |
| together with the team, 8 / 14 / 20 soldiers around it | - | 0.208 / 0.417 / 0.542, 24 matches each | rejected |
| **once the strike force has passed it**, below 90 % or 40 soldiers | 0.562 (0.458 - 0.677), 48 matches | 0.833 (0.722 - 0.944), 36 matches | in use |

The first version beat the plan before it clearly and lost to the scripted player, whose squads wait in the middle: a player has to be measured against more than one opponent. The version in use shows no measurable gain; it is in
because it was asked for and does no harm. The score against the scripted player is lower than the 0.97 above because the rules changed and the scripted player got stronger.

### What each stage adds

Each stage was switched on or off against the player as it is, on held-out seeds.

| Stage | SLAI part | Tested as | Matches | Score | Consequence |
|---|---|---|---:|---:|---|
| Planning, team plan | GangUP `slai/plan.py` | with v. without | 48 | 1.00 | in use |
| Reasoning | GangUP `slai/inference.py` | a raid on the Main recalls the force (`raid_n` 8) | 36 | 0.50 | shown, no say |
| Prediction | Prediction Agent | no assault while the enemy is expected to come (`wait` 0.6) | 36 | 0.50 | shown, no say |
| Adaptation in a match | `lesson` 4 | a failed assault makes the next wait for more soldiers | 36 | 0.46 (0.36 - 0.53) | off |
| Knowledge | governed repository | tactics off | 36 | 0.50 | no measurable effect under the plan |
| Learned opponent model and biases | GangUP `slai/agents/learning.py` | off | 36 | 0.50 | no measurable effect under the plan |
| Learned policy | external learner | trained, see below | 48 | 0.49 (0.46 - 0.52) | not promoted |

A score of exactly 0.50 with no spread means the stage changed no result: the pairs of matches ended the same way. Under the plan the squads follow the plan's orders, so what the Planning Agent masks, the
tactics favour or the Collaborative Agent arbitrates among squad objectives no longer reaches them; the Collaborative stage still forms the squads. Perception, Learning, Evaluation and
Observability agents feed telemetry only, and the Safety Agent's verdict is advisory.

### Prediction, scored

8413 recorded observations from 16 matches.

* **Movement** of a visible enemy: mean error over 1 s / 2 s was 0.63 / 1.02 m for "it stays where it is", 0.64 / 1.48 m for its last speed, 0.70 / 1.56 m for the best of three Kalman filters. The filter is less accurate
  than doing nothing, so GangUP does not forecast positions.
* **Intent** of the visible group (close, hold, withdraw) one second ahead, 6060 cases, log loss: chain over the match so far 0.55, frequency count 0.70. The forecast is better, and it is shown. It did not make the
  player stronger.

### A coarse simulation: not included

A Lanchester model (soldiers, Mains, range saturation) was fitted on 30 scripted matches and tested on 30 others, over all maps: losses in the next 10 s, 1236 cases. It explained half the variance
(R2 0.50; plain linear regression 0.52) and named the side that would lose more in 70 % of 222 clear cases. A third of the calls wrong is too many to plan attacks with, so there is no simulation stage.

### Fairness

SLAI v SLAI first gave Green 22 of 24 decided matches. The engine is even (scripted v scripted: Green 97, Red 87 of 200; equal masses: 21 v 19). The cause was in GangUP's `nearest_free`: a destination inside a wall was moved to
the first free angle tried, which put Green's squads in front of the wall and Red's behind it. Now the point nearer the middle is taken for both; 36 matches afterwards: Green 15, Red 19, 2 undecided.

### SLAI v SLAI: latency

Real agents, 400 ms client deadline, 4 matches of 240 s, two-core machine that was also training: Green 1920 decisions, 14 fell back (0.7 %); Red 1920, 2 (0.1 %). Service time 16 ms median, 65-83 ms at the
95th percentile; no request waited in the queue.

### Limits

* Two opponents and self-play only. No person has played it in these measurements. A player who finds a counter (for instance, striking while the team waits for soldiers) has not been simulated.
* It is patient: an average match takes about four minutes, and two such players against each other can take ten or stay undecided.
* Easy and Normal difficulty were not measured.

## Policy learning against a pool

`python tools/learning_experiment.py --pool`, 180 training matches in turns of 20 against the scripted baseline, the player before the team plan and itself, on all maps, through SLAI's external-learning service
(temperature 2, learning rate 10, batches of 4, 120 optimiser steps). Gate: head to head against the player in production, 24 unseen seeds from both sides.

Result: 22 won, 23 lost, 3 undecided: 0.490, interval 0.458 - 0.521. **Not promoted**; the player plays without the learned policy, as before. In 21 of 24 seeds nothing changed: under the plan the
learned heads only decide what the Main does in contact.

---

# Learning evaluation before the team plan

*Everything below was measured on the squad policy alone, on Crossroads, and is kept as it was.*

What was measured, how, and what it does and does not show. Every number below is rendered by `tools/learning_report.py` from `docs/learning_experiment_report.json`, which `tools/learning_experiment.py`
wrote from real matches of the TypeScript engine (`src/tools/headless.ts`) against a `python -m slai.server --agents lite` process. Nothing is simulated or hand-typed.

## Verdict

**No improvement was demonstrated, and the promotion gate correctly rolled the candidate back.** After 200 training games per configuration the learned policies score slightly above the imitation policy against the scripted
opponent (validation +0.04 / +0.07, test +0.06 in score per seed), but every confidence interval contains 0, no sign test is significant, and in the head-to-head the candidate scored *below* the imitation policy (0.39, vs even -0.11,
also not significant). The honest reading is "no detectable difference at this sample size", not "it learns to win" and not "it got worse". Production stays the imitation policy (`--learning off`, the default).

What **is** established is the machinery: the full cycle runs on real engine games, parameters really change, checkpoints restore bit-identically in a fresh process, evaluation cannot train, and the gate rejects what it cannot demonstrate.

## Protocol

* Opponent: the engine's scripted baseline director, `hard`. Own service per arm; learner state per candidate.
* Seeds: training 100000+ (never reused for evaluation), validation 20000-20023 (selection and gate), test 30000-30039 (touched once, after the candidate was chosen), head-to-head 31000-31019.
* Design: every seed is played on **both** sides; the two games of a seed are one paired observation (mirrored sides, paired by seed). Statistics: Wilson intervals for rates, bootstrap (20 000 resamples of seeds) for paired differences, exact two-sided sign test on non-tied seeds.
* Arms: *imitation* = previous production (`--learning off`); *untrained* = learner in evaluate mode on an empty state directory (a control: it must equal imitation exactly); *candidate* = learner in evaluate mode restored from the trained checkpoint **in a fresh process**.
* Candidates: two hyper-parameter configurations (`temperature` 3 / `learning_rate` 4 and `temperature` 2 / `learning_rate` 10, both `max_param_norm` 8, batch 4 episodes, shaping 0.3), chosen after a 100-game pilot (temperature 4, learning rate 0.5) whose parameter steps were only about 0.003-0.01 per update and whose score did not change. Selection used validation seeds only; the test seeds were touched once.
* Gate: promote only if the lower 95 % bound of the validation improvement is above 0; otherwise roll back to the previous production policy.
* Training scores are sampled-action scores of a changing policy; they are shown for the curve only and are **not** an evaluation.

Seeds: train 100000+, validation 20000..20023, test 30000..30039. Design: each seed on both sides (mirrored); paired by seed. Gate: lower 95 % bound of validation improvement > 0.0. Training games per config: 200.

### Training

| config | hyper-parameters | games | optimizer steps (squad / main) | episodes consumed | last-20 training score (first → last) |
|---|---|---|---|---|---|
| c1-T3-lr4 | `{"temperature": 3.0, "learning_rate": 4.0, "max_param_norm": 8.0, "gamma": 0.999}` | 200 | 50 / 50 | 200 | 0.20 → 0.30 (sampled actions; not an evaluation) |
| c2-T2-lr10 | `{"temperature": 2.0, "learning_rate": 10.0, "max_param_norm": 8.0, "gamma": 0.999}` | 200 | 50 / 50 | 200 | 0.17 → 0.47 (sampled actions; not an evaluation) |

### Validation (selection; held-out seeds, learner frozen)

* imitation (previous production): 17W / 25L / 6D of 48 - score 0.417 (Wilson 95 % [0.288, 0.557])
* untrained learner in evaluate mode: 17W / 25L / 6D of 48 - score 0.417 (Wilson 95 % [0.288, 0.557]); identical to imitation game for game: **True**; state unchanged by evaluation: **True**

| candidate | score | improvement vs imitation (paired by seed) | evaluation changed no parameters |
|---|---|---|---|
| c1-T3-lr4 | 20W / 24L / 4D of 48 - score 0.458 (Wilson 95 % [0.326, 0.597]) | +0.042 (bootstrap 95 % [-0.125, +0.198]; 11 seeds better / 6 worse / 7 tied; sign test p = 0.332) | True |
| c2-T2-lr10 | 22W / 23L / 3D of 48 - score 0.490 (Wilson 95 % [0.354, 0.626]) | +0.073 (bootstrap 95 % [-0.115, +0.250]; 10 seeds better / 6 worse / 8 tied; sign test p = 0.454) | True |

### Promotion decision

* selected (best validation mean): **c2-T2-lr10**; gate: lower 95% bound > 0.0
* validation improvement: +0.073 (bootstrap 95 % [-0.115, +0.250]; 10 seeds better / 6 worse / 8 tied; sign test p = 0.454)
* **ROLLED BACK: production stays the imitation policy (previous production)**

### Test seeds (touched once, after selection; candidate restored in a fresh process)

* imitation: 32W / 40L / 8D of 80 - score 0.450 (Wilson 95 % [0.346, 0.559])
* candidate: 38W / 36L / 6D of 80 - score 0.512 (Wilson 95 % [0.405, 0.619])
* candidate − imitation: +0.062 (bootstrap 95 % [-0.087, +0.206]; 17 seeds better / 13 worse / 10 tied; sign test p = 0.585)
* evaluation changed no parameters / no optimizer step: **True**; restored heads: `{"squad": {"hash": "b96175812ded1378", "step": 50, "consumed": 200}, "main": {"hash": "c887aa0c3118ac35", "step": 50, "consumed": 200}, "optimizerSteps": 0, "checkpointsRestored": 2}`
* restore determinism (two independent restores, 8 seeds × both sides): identical games = **True**

### Head to head (candidate vs imitation policy, each seed on both sides)

* 40 games: candidate 11 W / 20 L / 9 D - score 0.388 (Wilson 95 % [0.253, 0.542]); vs even: -0.113 (bootstrap 95 % [-0.250, +0.025]; 4 seeds better / 10 worse / 6 tied; sign test p = 0.180)


## Integrity checks that passed

* The untrained evaluate-mode learner reproduces the imitation policy game for game (same winners, reasons, durations, kills): the learner adds nothing until it has been trained.
* Evaluation changed nothing: parameter hash, training step and consumed episodes were identical before and after every evaluation arm; zero optimizer steps.
* Restoring the checkpoint in two independent processes replays identical games.
* No fallback decisions in the test arms (all decisions were answered by the service).

## What this does not show, and limits

* **Power.** 40 seeds (80 games) detect only large differences: the half-width of the 95 % interval on the test difference is about 0.15. An improvement of a few percentage points - what 200 games of REINFORCE on a near-deterministic prior could plausibly give - is invisible here. More training and many more evaluation games are the way to learn more; the harness takes `--train-games`, `--val-seeds`, `--test-seeds`.
* **Opponent.** Everything is against one scripted opponent. A policy that improves against it could be exploiting it; the head-to-head against the imitation policy is the first step away from that, and it did not favour the candidate.
* **Two configurations, one selection step.** Picking the better of two on validation inflates the validation estimate slightly; the test estimate is unaffected by that choice.
* **Reproducibility.** The engine and service are deterministic given the seed (the restore check shows it); training depends on the sampler seed (`--learning-seed`, 1 here) and on game order. Re-running with the same seeds should reproduce these numbers on the same code; this was run once.
* **Lite agents.** All games used the built-in lite agents. The real SLAI agents could not be loaded in the build sandbox (no torch); how the learner interacts with them in play is verified only by the bridge's contract tests.
* **Not a guarantee.** Online learning is not guaranteed to improve any individual game, and nothing here says it will.

## Reproduce

```powershell
cd G:\GAIA\AI\SLAI\applications\GangUP
$env:SLAI_ROOT = "G:\GAIA\AI\SLAI"
python tools\learning_experiment.py --out .\experiment --slai-root $env:SLAI_ROOT `
  --configs '[{"name":"c1-T3-lr4","hyper":{"temperature":3.0,"learning_rate":4.0,"max_param_norm":8.0,"gamma":0.999}},{"name":"c2-T2-lr10","hyper":{"temperature":2.0,"learning_rate":10.0,"max_param_norm":8.0,"gamma":0.999}}]' `
  --train-games 200 --val-seeds 24 --test-seeds 40
python tools\learning_report.py .\experiment\report.json
```

Two cores took about 22 minutes for this configuration. Add `--skip-test` to stop after selection and the gate.

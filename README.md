# GangUP

A top-down, real-time hybrid of tactical action and squad strategy, implemented from **GangUP Game Design Document v0.3**.
Two factions, **Green (you)** and **Red (SLAI)**, each fight with one **Main** (rifle + sword, directional rear shield) and up to
**50 soldiers**, reinforced in waves by Main health. Capture the fight by controlling your Main directly and ordering up to nine
squads.

| Layer | Language | What it does |
|---|---|---|
| Simulation engine | **TypeScript** | Authoritative 60 Hz fixed-step rules: movement, hitscan rifle, sword, shields, vision, waves, streaks, Last Stand |
| Client | **TypeScript** (Canvas 2D + WebGL 2 + DOM, no library) | 2D and 3D view,  HUD, controls, menus, pause / surrender / result screens; the phone page |
| **SLAI** (intelligence) | **Python 3** | Decision service over the **real SLAI agents** (`<SLAI>/src/agents`: Perception, Planning, Prediction, Collaborative, Learning, Knowledge, Evaluation, Safety, Observability) around a trainable tactical policy; also hosts the built game. A stdlib-only `--agents lite` mode exists for machines without the SLAI checkout |

The engine never waits for SLAI. If the Python service is slow, offline or returns garbage, a deterministic scripted policy takes over
for that decision (GDD 12.3, R10.3) and SLAI is re-probed automatically.

## Run it

GangUP lives in `<SLAI>/applications/GangUP`. With the pre-built `dist/`, run from that folder with the Python environment of the SLAI repo
(it has the dependencies the real agents need):

```powershell
cd G:\GAIA\AI\SLAI\applications\GangUP
& G:\GAIA\AI\SLAI\venv\Scripts\python.exe -m slai.bridge        # 1) diagnose: loads the 9 real agents, runs probe decisions, prints what each did
& G:\GAIA\AI\SLAI\venv\Scripts\python.exe -m slai.server        # 2) serve the game AND the SLAI API on http://127.0.0.1:8765
```

Open <http://127.0.0.1:8765>, pick an opponent and difficulty, press **Start match**. The menu shows `real SLAI agents 9/9`.

```bash
python3 -m slai.server --agents lite       # stdlib-only built-in agents (no SLAI checkout, no torch): used by CI and offline demos
python3 -m slai.server --strict-agents     # refuse to start unless all nine real agents load
python3 -m slai.server --only collaborative,observability   # load just these real agents (the rest use the built-in fallback)
python3 -m slai.server --budget safety=400 --safety-enforce  # per-call time cap (ms); let a SafetyAgent 'block' verdict hold fire (default: recorded only)
```

The SLAI checkout is found automatically (walking up from `slai/bridge`), or via `--slai-root` / `$SLAI_ROOT`.

Start-up takes about a minute: the agents load, then warm up (Perception, Safety ...).

To rebuild the client (needs TypeScript: `npm i` or a global `tsc`):

```bash
npm run build                     # tsc -p tsconfig.build.json && node tools/build-static.mjs  → dist/
npm run play                      # build + start the server
```

**Modes**: *Player v SLAI*, *Player v NPC* (the scripted policy; no Python needed, only the static files), *NPC v SLAI* and *SLAI v SLAI* (both to watch). Difficulty changes only SLAI's planning
rate and reaction delay (easy 0.5 Hz / 1.1 s, normal 1 Hz / 0.4 s, hard 2 Hz / 0.15 s); it never changes damage, accuracy, vision, health or spawning (GDD 13.4).

**Play with phones**: one or two people play on their phones and the computer is the shared big screen. Press *Play with phones*, scan the code, enter the 4 characters. *Player v NPC*, *Player v SLAI* and *Player v Player*;
no app, account or internet. Hosting, joining, the Windows firewall and the limits: [docs/MULTIPLAYER.md](docs/MULTIPLAYER.md). `--phone-port` changes the port (8766), `--no-phones` switches it off.

**Maps** (`src/engine/arena.ts`): all are mirrored left to right and top to bottom, with the same size, spawns, zones and central supply. *Random* picks by the seed, so a seed is still one match.

| Map | |
|---|---|
| Crossroads | two central blocks and three lanes; the original map and the default |
| Plains | little cover, long lines of sight |
| Corridors | three long lanes with few gaps between them |
| Courtyard | the supply lies in a walled court with four gates |
| Ruins | many small blocks |
| Bastion | strong walls around each base |

**Watching**: choose *Follow* P1 (Green), P2 (Red) or Both in the menu, or with the buttons at the top right during the match. P1 and P2 show only what that team sees, with its last-known markers, sounds,
warnings and status; Both shows what the two teams see together, with neutral names and a table of both. Switching changes nothing in the match.

**Shot lighting**: every shot carries a soft light from muzzle to impact that lights floor and cover; walls block it. A shot by someone you cannot see shows no light except on your own unit it hits.
Menu: *Full*, *Reduced* (muzzle and impact only) or *Off*.

## Rules added to the GDD

These go beyond GDD v0.3 (now "rules version 4"). A replay is played by the rules it was saved with. The numbers are in `src/engine/constants.ts` (`SUPPLY`, `AURA`, `MAIN.sprint`, `SPRINT`) and `view3d/lightfield.ts` (`LAMP.reverse`).

| | |
|---|---|
| **Supply crate** | Besides up to 20 rounds it brings 1 to 3 soldiers to your reinforcement area and gives back 20 to 35 % of full health and shield. Both are drawn anew each time, from the seed. Nothing goes over its limit. It is taken when it gives at least something |
| **The Main's presence** | Your soldiers within 6 m of your Main have a shield that takes 20 % more and aim 50 % better (half the spread); up to 7 m 10 % and 20 %. The rings do not add up, and end when the Main falls. Thin circles show them |
| **Sprint** | Hold Shift while driving forward: 6 m/s instead of 4, for up to 5 s; then 15 s of rest. Let go early and what you did not use stays: 2 s of sprint need 6 s of rest. Once you are out of breath, all 15 s have to pass. While you sprint your Main's shield takes 10 % less. The bar below the shield (on the phone: the text above the stick) shows it. With the sword, Shift + click is still a thrust. Computer-played Mains sprint when they retreat or fetch the supply |
| **Touching an enemy** | Costs 5 health, or 1 shield where the shield covers that side. The shield's bonuses count here as for any blow: 0.83 near the Main, 1.25 with Press, 1.11 while sprinting |
| **Lights when backing up** (3D) | 10 % less light ahead, 20 % more around the back. Only light: what a unit sees does not change |

**How they meet.** Everything that changes a shield is multiplied (Press near the Main: 1.25 / 1.2). Spread knows standing and moving, in either direction; turning on the spot and sprinting add nothing. Wave and crate share the limit of 50; in the
same tick the wave comes first. Below 10 % health no wave comes, but the crate still brings soldiers, and so ends a Last Stand. `tests/interplay.test.ts` holds this together.

**Versions.** 1: without all this. 2: crate, presence, sprint without a price. 3: the price of a sprint, computer players fetch the crate. 4: the inner ring is 6 m instead of 5 m, so that the soldiers without a squad, who stand 5.5 m from a defensive Main, are inside it; shield bonuses count when units touch.

## Cameras

Choose one at the top left at any moment, or press **B** for the next. The choice is remembered on the device and works in 2D and 3D. None shows more than your team sees.

| | |
|---|---|
| **Arena** | The whole arena; up is always the same direction |
| **Follow + turn** (default) | Behind the unit, turning with it |
| **Follow** | The unit in the middle; the map does not turn by itself |
| **First person** | Through its eyes. Only in 3D, so it switches that on |

**Turning by hand** (3D): hold the right mouse button and move, in every camera. In *Follow + turn* and *Follow* it goes all the way round the unit, in *Arena* and *First person* up to 60 degrees to either side. *Arena* and *Follow* stay as you leave them; *Follow + turn* and
*First person* swing back when the Main drives or turns. Choosing the same camera again resets it. In first person the mouse does not turn the Main while the button is held.

**Follow a soldier**: select one (Ctrl + click) and press **N**, or just press N for the first. N and Shift + N go to the next and the previous one, **J** goes back to the Main. Only the camera goes: you drive and fire the Main as before, and the
soldier keeps its orders. An arrow at the edge shows where your Main is. When the soldier falls the camera returns by itself. In a soldier's first person the mouse is not locked, since it would turn a Main you do not see.

Spectators choose apart from players; in 2D they begin with the whole arena. The shared screen of *Player v Player* keeps its own camera. Code: `cameras.ts`, `flatCamera.ts`, `subject.ts`, `view3d/camera.ts`.

## 2D and 3D

The same match can be played in 2D (the default) or 3D. Choose *View* in the menu, or press **T** at any moment: the match goes on and is not affected. The choice is remembered, as are camera tilt and zoom.

* **Follow + turn**: the camera follows behind your Main. Hold the **right mouse button and move** sideways to turn it around the Main, up or down to tilt it (20 to 80 degrees). It swings back behind the Main when you drive on; when watching it stays. Turn the **wheel** to zoom. A container that would hide the Main turns see-through.
* **First person** (**P**): of your own Main: click the picture and the mouse turns it, no faster than A / D do; Esc frees it. The turret tilts by itself to what it will hit. The mark is red on an enemy, orange when an ally
  is in the way. The rules are flat: looking up or down never decides a hit.
* **Dark**: the units' own lamps are the only light. Each lights exactly what it can see (24 m, 220 degrees, stopped by cover); a Main's lamp is brighter and reaches 27.6 m, but its *sight* stays 24 m.
* **Orders** work as in 2D, on the ground, on a unit, or on the small map; a short right click gives the order when the button comes up. With the mouse locked they go to the yellow dot in the middle.
* **Watching**: the camera is with the Main of the followed team; with *Both* a button changes to the other Main.
* **Quality** (menu): Low, Medium, High. The number above the small map is the frame rate. Without WebGL 2, or when a model cannot be loaded, the game says so and goes on in 2D.

The 3D view (`src/client/view3d/`) only reads the match. `frame.ts` is the one place where units are taken over, and it asks the same `MatchView` as 2D: a hidden enemy gives no model, lamp, wreck or mark.

## Controls (GDD 15.1)

| Input | Action |
|---|---|
| W / S / A / D | Forward / backward / rotate left / rotate right (the Main fires along its facing) |
| Shift (hold) + W | Sprint: 5 s, then 15 s of rest |
| Left click (hold to repeat) | Rifle fire, or Wide Swipe when the sword is equipped |
| Shift + left click | Focused Thrust (sword equipped only) |
| Tab / R | Switch rifle ↔ sword / reload |
| Q / E | Defensive / Offensive stance |
| 1–9 | Select squad |
| Ctrl (⌘) + click / drag | Select soldier(s); normal left click never selects |
| Shift + 1–9 | Create or replace that squad from the selection |
| Right click terrain / visible enemy | Squad move / set target preference (**Shift + right click** = set rally point) |
| F, right click ally · L, right click member | Follow ally · set squad leader |
| Z X C V · H · G | Defend / Press / Harass / Disengage · Hold · cycle Compact → Line → Spread |
| Esc / Space | Cancel targeting or open menu / pause |
| T | Switch between 2D and 3D |
| B · P | Next camera · first person and back |
| N / Shift + N · J | Camera: follow the selected soldier, then the next / previous · back to the Main |
| Wheel · right button (hold) + move | Zoom · 3D: turn and tilt the camera |
| M | Mute / unmute all sound (volume sliders: menu and pause screen) |

HUD (GDD 15.2): Main HP/shield and streak shield bonus, weapon/magazine/reserve, sword strain and overload, stance, soldier count,
reinforcement countdown and the **wave arithmetic** line (`Base 5 + streak 1 = 6; capacity ok; received 6`), kill-streak progress / 30 s window /
40 s duration / 90 s cooldown, Last Stand timer, and nine squad cards (roster, health, doctrine, formation, objective, target,
engaged / retreating / blocked badges). Enemies are drawn only while the allied team can currently see them; an enemy lost behind cover
leaves a dashed `?` marker at its *last seen* position for at most 3 s. Green uses round outlines, Red diamond outlines; squads carry numbers
and selection rings, so colour is never the only cue (GDD 15.4).

## Effects and sound

**Hit feedback** (`src/client/effects.ts`, drawn by `renderer.ts`; visual only, never part of the simulation or the replay): whoever is hit is knocked back
a few pixels and vibrates for about 70 ms (never fewer than two rendered frames) and flashes white; the shooter recoils against its aim, a swordsman lunges along the swing.
Further effects: muzzle flashes, impact sparks (red for bodies, blue for shields, grey for cover), death bursts (larger for a Main), supply and wave pulses, reload
and streak rings, a camera tremor and a red screen-edge pulse when *your* Main is hurt, and a heartbeat vignette below 20 HP (stronger below 10). Every number is in `IMPACT`.

**Sound** (`src/client/audio/`): the code is complete, the sound files are yours to add. `cues.ts` lists the 60 cues (the ones you asked for are marked *requested*), `gameAudio.ts`
maps engine events and the state of your Main to them, `manager.ts` is the mixer (Master / Effects / Music, mute, rate limits, random variants, music crossfade, unlock
after the first click). Put `shoot_main.ogg` (or `shoot_main_1.ogg`, `_2` ... for variants) into `assets/audio/`, run `npm run build`, reload. A cue without a file is silent and
harmless. `npm run audio:check` shows what is still missing, `assets/audio/README.md` lists every cue with the moment it plays. Enemy sounds respect the fog of war.

## Where the GDD lives in the code

| GDD | Code |
|---|---|
| 3, 4 attributes, speed `F=V×M`, `B=F×0.7` | `src/engine/constants.ts`, `movement.ts` |
| 5 rifle (falloff, spread, ally/cover blocking), sword (swipe, thrust, strain, overload) | `combat.ts` |
| 6 vision (24 m, 220°, nine-point LoS, 3 s memory, shared view) | `visibility.ts` |
| 7 rear shield, contact damage, healing caps | `combat.ts`, `collision.ts` |
| 8, 9 waves, supply pickup, kill streak | `economy.ts` |
| 10 squads, doctrines, formations, bodyguards | `squads.ts`, `soldierAI.ts`, `locomotion.ts` |
| Replays: reading and playing them again | `replay.ts` |
| 11 Last Stand, terminal rules, draws | `match.ts` (`evaluateTerminal`) |
| 12, 13 SLAI protocol, agents, policy, difficulty | `src/ai/*`, `slai/*` (see `docs/SLAI.md`) |
| 15 controls and HUD | `src/client/*` |
| 17 fixed step, tick order, seeded RNG streams, determinism | `match.ts`, `rng.ts` |
| Appendix Official Ruleset | `constants.ts` + `tests/engine.test.ts` |

## Verification

```bash
npm run typecheck        # strict TypeScript
npm test                 # 166 tests: rules that meet each other, the stick, the cameras and tilting, phones (hidden information over whole matches, shared screen, replays, touch), the added rules, 3D view (hidden units, light, picking, camera, no overlaps, same match as in 2D), maps, spectator views, shot lighting and what they may show, engine rules & boundaries, determinism, 50v50 stress, AI fuzzing, director fallbacks, episode/finish reporting, client logic, hit effects, sound cues
npm run test:py          # 189 tests (phones: codes, seats, boundary, WebSockets; and those that need a SLAI checkout skip themselves without one): schema, safety, policy, orchestrator, HTTP server, trainer, episode-idempotent learning, persistent policy learning (SLAI's real learner), the governed tactics repository, stance hysteresis, real-agent bridge (some run the genuine Collaborative/Observability agents when a SLAI checkout is present)
npm run test:e2e         # a host and touch phones in Chromium, from the code to the rematch; then the cameras, the stick and tilting (needs Playwright, see tests/e2e/lib.mjs)
npm run audio:check      # which sound cues still have no file in assets/audio
npm run headless -- --matches 10 --mode slai --url http://127.0.0.1:8765 --map all   # SLAI vs scripted baseline on every map in turn
python3 tools/plan_experiment.py --against scripted --seeds 24                        # the team plan, measured with intervals
```

Measured here: a 50 v 50 fight costs ≈ 1.8 ms per 60 Hz tick (budget 16.7 ms); the SLAI service answers in ≈ 0.4 ms locally (≈ 10 ms
including browser round trip). The client was also driven in headless Chromium (movement, firing, drag-select, squad creation, orders, pause,
surrender, live SLAI decisions, spectate).

## Training SLAI

```bash
npm run headless -- --matches 30 --seed 100 --difficulty hard --log data/selfplay_a.jsonl   # self-play observations
python3 -m slai.train --data data/selfplay_a.jsonl --out slai/data/weights.json
```

See `docs/SLAI.md` for what is learned, what is not, and the honest evaluation.

**Persistent learning across games** (off by default): `python -m slai.server --learning train --learning-dir slai/data/policy` learns from finished games through SLAI's external-learning service and checkpoints atomically;
`--learning evaluate` serves the restored policy frozen. In a measured run (200 training games, held-out seeds, mirrored sides) **no improvement was demonstrated** and the promotion gate rolled the candidate back - see `docs/LEARNING_EVALUATION.md`.
`docs/INTEGRATION_AUDIT.md` lists what was fixed in the GangUP × SLAI integration, what was verified, and what could not be verified.

## Known limitations

* SLAI plays by a **team plan** on top of an imitation of the scripted objectives: it waits until the team is strong, strikes as one mass and comes back when the force has shrunk. Under the rules before the richer crate it scored 0.97 against the scripted
  baseline (104 matches, six maps) and won 104 of 104 against the player before it (`docs/LEARNING_EVALUATION.md`). No person has been measured against it.
* The GDD marks several constants as unvalidated; they are implemented exactly as written. Observations from play-testing: Main-vs-Main duels resolve very quickly, and one side
  can be snowballed by an early Main kill. These are tuning questions, not engine bugs.
* Balance (scripted vs scripted, 30 matches, seeds 700–729, 7-minute cap): Green 11, Red 14, and 5 matches undecided at the cap (average decided length ≈ 3 min). Stalemates can therefore happen;
  the GDD defines no match time limit, so none was added.
* Rules version 4 leaves the balance between computer players where it was (same seeds, all maps, built-in agents, 7-minute cap): scripted against scripted, 120 matches: Green 52, Red 57, 11 undecided before; 54, 55, 11 after. SLAI against the scripted
  player, 60 matches: 0.72 (0.62 to 0.81) before, 0.78 (0.68 to 0.87) after. The difference is within chance. `npm run headless -- --rules 3` plays by the older rules.
* The added rules have not been balanced for people. The scripted player fetches the crate below 70 % health or 15 soldiers and is stronger for it (0.675 against itself without). SLAI's Main fetches it below 90 % or 40 soldiers, once its strike force has passed it. SLAI scores 0.83 against the scripted player under these rules (36 matches, built-in agents); see *Fetching the crate* in `docs/LEARNING_EVALUATION.md`.
* Windows may offer *Sticky Keys* when Shift is pressed five times in a row; it can be switched off in the Windows settings.
* Remapping keys (GDD 15.1 "SHOULD") is not implemented, and no sound files are shipped (the sound system is ready, see *Effects and sound*).

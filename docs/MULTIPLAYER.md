# Playing with phones

The computer runs the match and is the big screen. Players open a page in their phone's browser, enter a 4-character code and play by touch. No app, no account, no internet.

## Hosting

1. Start the server as always (`python -m slai.server`) and open <http://127.0.0.1:8765>. The four modes without phones work without this page; playing with phones needs the server.
2. Press **Play with phones**. The lobby shows a QR code, the address and the code.
3. The first phone to join chooses the mode: *Player v NPC*, *Player v SLAI* or *Player v Player*. For *Player v Player* the lobby waits for a second phone with the same code.
4. Choose the map and the other options. When everybody has pressed **Ready**, press **Start**.

| Setting | Who |
|---|---|
| Mode | The first phone |
| Map, seed, shot lighting, 3D quality; difficulty where a computer plays | Host |
| What the big screen shows in Player v Player | Host, in the lobby; fixed for the match. Players see it before they press Ready, and a change asks them again |
| Sound | Host; only the computer plays sound |
| Stick side, button size, turning speed | Host, for each player, in the lobby and on the pause screen |
| Pause, go on, end the match, swap sides, remove a player | Host |
| Play again | Host at any moment after a match, or all players together on their phones |
| Camera, which soldier it follows, tilting | The player, on the phone |
| Give up | The player (phone menu) |

After a match nobody has to go back to the lobby or enter the code. **Play again** on the big screen starts the next match at once, with the same players, sides, mode and options (and a new map, if the map is *Random*); it also starts when every player
has pressed **Play again** on the phone. **Back to the lobby** is for changing something; the seats stay. Only a player who presses **Leave** needs the code again, and so does everybody once the host closes the game with **Close and back to the menu**.

The code lasts 30 minutes; **New code** makes another. The match goes on when the host window loses the focus. If the window is hidden or minimised the browser stops drawing, so the match pauses and tells the players why: keep it visible.

## Joining

Scan the QR code or type the address with `http://` and the number after the colon. Enter the code (upper or lower case) and a name. The first phone is Green, the second Red; the host may swap them. A further phone reads "This match is full".

Turn the phone sideways.

| Finger | Does |
|---|---|
| Stick | The Main turns to where it points and drives there, see below. Beyond its edge: sprint, up to 5 s, then 15 s of rest; the text above the stick counts |
| FIRE / SWIPE (hold) | Rifle, or wide swipe with the sword |
| Thrust, Sword / Rifle, Reload, Attack / Defend | Thrust (sword only), switch weapon, reload, stance |
| Tap a number 1-9 | Select that squad; tap it again, or **Orders**, for its menu |
| Tap the ground / an enemy in sight | The selected squad goes there / makes it its target |
| **Orders** | Doctrine, formation, hold, follow, leader, rally point |
| **Select**, then tap soldiers or draw a box, then tap a number | Make that squad |
| **3D** / **2D** | The 3D picture, or the map |
| **View** | The camera, following a soldier, tilting |
| Two fingers | Zoom and look around; in 3D zoom, turn and tilt the camera, in first person look aside. **Back** or **Centre** ends it |

### The stick

It is read from your Main, whatever the camera: **up is the way the Main faces, right its right side, left its left side, down behind it.** Holding right means: turn right once and drive on, not turn in circles.
**Up is always straight on:** slide the thumb from the right to up and the Main goes on the way it faces by then; slide on to the left and it turns left from there. The stick's middle is where your thumb comes down, so only the way you drag counts.

* How far you push sets the speed. Just outside the middle the Main only turns, which is for aiming; beyond the edge it sprints.
* Almost straight down (25 degrees to either side) it backs up without turning, so the shield and the lights stay where they are. It turns again beyond 40 degrees; the gap keeps a trembling thumb from switching back and forth.
* Gold on the map, and on the ground in 3D, is where the stick sends the Main. In the pictures that do not turn, white is its front.
* The Main turns and drives no faster than with the keys. *Turning speed* (host) can make it turn more slowly.
* After a pause or a gap in the Wi-Fi the same touch still means the same direction.

### Cameras

**View** offers the whole arena, follow and turn (default), follow without turning, and first person. Each works on the map and in 3D; first person is always 3D. The phone remembers the choice. Nobody is told of it: every phone gets the same messages with every camera.

*Follow a soldier*: **Select**, tap one, **Camera: follow**; or **View > Follow a soldier** for the nearest. The arrows go to the previous and next, **Back to Main** returns, and so does the soldier's death. The stick still drives the Main.

**3D** (the button beside *View*) is each phone's own choice and does not depend on what the host's screen shows. It loads 1.9 MB when it is first chosen and needs WebGL 2. The phone times it: when half of 60 pictures take longer than 36 ms it draws fewer pixels, and if that does not help it takes 3D and first person off the list, says why, and goes back to the map. *View > Use 3D anyway* has it all the same.

**Tilting** (first person, off by default): turn the phone to look aside, tip it to look up or down; **Centre** makes the present position straight ahead. Sensitivity and smoothing are in *View*. It never steers the Main. Browsers give the motion sensor
only to `https` pages, and this page is `http`: so for now it is not offered, *View* says so, and two fingers do the same. See *Tilting needs https*.

The map shows only what your team sees now. Walls you have never seen are black, walls seen earlier stay as an outline, and `?` marks for three seconds where an enemy was last seen.

## The big screen in Player v Player

Nobody can be followed, and the camera belongs to nobody. The host may zoom (wheel), turn and tilt it (right mouse button). 3D is the default, T changes to 2D.

* **Everything**: the whole arena and all units, without fog. Both Mains always stay in the picture. Players who can see the screen see each other.
* **Shared sight**: only what both teams know. A unit is shown only while the other team sees it. Walls, zones and the place of the supply are always shown.

Shared sight follows its rule that nothing may be given away also where that shows less than the overlap of both teams' sight:

* The floor is lit where a *shown* unit of each team sees it. The whole overlap would have edges that point at hidden units.
* The crate is drawn only while its place is lit like that; otherwise the screen would tell that somebody has taken it.
* No last-known marks, waves, streaks, orders, soldier counts or a Main's exact numbers. A shown unit has its health bar: its own player knows it and the other sees it.
* A shot into something unseen looks and sounds like a shot that hit nothing. The camera moves only for shown units.
* A unit appearing on the screen tells its owner that it is being seen. That is what this view is.

## Lost connections

A reload or a lost connection returns to the same seat. The controls are released after 300 ms without a word from the phone; after about four seconds the connection counts as lost. The match pauses and names who is missing, in all modes. When everybody is back it goes on after three seconds. After 60 seconds the host may also give the seat to a new phone: a new code appears, and whoever enters it takes over that side.

When the host page closes, the room ends and the phones say so. The match lives in that page: reloading it ends the match.

## When a phone cannot connect

* **Same network?** Phone and computer must be in the same Wi-Fi or cable network. A guest network or mobile data does not work.
* **Windows firewall.** The first time, Windows asks whether Python may be reached on the network: allow it for *private* networks. If you refused: *Windows Security > Firewall & network protection > Allow an app through firewall*, and tick *Private* for the `python.exe` you start GangUP with. Or allow incoming TCP on port 8766 for private networks. The network itself must be set to *private* in Windows.
* The port is 8766, or another free one when that is taken: go by the address on the screen. `--phone-port` changes it.
* Several addresses? Choose the one of the network the phones use. *Virtual* ones (WSL, virtual machines) are normally not reachable. Change it before anybody has joined.
* Some routers keep wireless devices apart ("client isolation"), and a VPN can hide the local network.
* The lobby says whether any other device has reached the address. If none has, it is the network or the firewall, not the code.

## Security

* **Two servers.** The ordinary one stays on 127.0.0.1. A second one listens on the one private address chosen, only while a lobby or match with phones exists. It has the phone page, its files (with the models and drawing code for first person, but no rules and no maps), `/hello`, `/join` and the player connection `/play`, and nothing else: no `/v1`, no settings, nothing of the host. The host's connection `/phones/host` exists only on 127.0.0.1 and only for the game's own page.
* **Code.** Random, no look-alikes (no I, L, O, 0, 1), 30 minutes. Eight wrong tries a minute for each device; after 40 in ten minutes the code stops working until the host makes a new one.
* **Seat.** A random 256-bit key in an `HttpOnly`, `SameSite=Strict` cookie; the server keeps only its hash. A team named by a phone is thrown away.
* **What a phone may say** is a list of seven kinds of message. Everything else, such as pausing, sound or control settings, is refused by the server and never reaches the host page. What passes is checked again by the page and then by the engine.
* **What a phone is told** is built for each player from a list of allowed fields (`src/client/phones/feed.ts`). Units have numbers of the phone's own, because the engine's would tell how many soldiers the enemy got.
* `Host` and `Origin` are checked, also for WebSockets. Size, rate and number of messages, requests and connections are limited. Only private network addresses.

**Not protected:** the connection is plain `http`, so somebody who can record traffic in the same network could read it. Play in a network you trust. The person at the computer controls the program.

## How it works

`phone <-> Python (slai/phones.py) <-> host page`, both over WebSockets. The host's browser runs the only simulation. Phones send held controls (where the stick points and how far, at once, and ten times a second as a sign of life) and one-off actions with an id, so a repeat runs once. The host sends each phone a picture of its state 30 times a second. When a phone or the Wi-Fi is slow, pictures are dropped, not queued. Walls, events and notices always arrive.

| Part | What it does |
|---|---|
| `slai/ws.py` | WebSockets with the standard library |
| `slai/phones.py`, `slai/qr.py` | Room, code, seats, the second listener; the QR code |
| `src/client/phones/` | On the host page: `link` (connection), `lobby`, `player` (a phone's input into `HumanController`; `src/client/drive.ts` turns the stick into the engine's controls, tick by tick), `feed` (what a phone is told), `protocol` (all formats) |
| `src/client/phone/`, `phone.html`, `phone.css` | The phone page: `main`, `link`, `map`, `touch`, `timeline`, `viewer` (cameras), `first` (3D in every camera, with the computer's `view3d/`), `tilt` |
| `src/client/view.ts`, `sight.ts` | `MatchView`: what the shared screen may show, and what it may tell of an event |
| `src/client/view3d/arenaCamera.ts` | The camera that belongs to nobody |
| `src/engine/replay.ts` | Reads replays of one player (version 1) and of two (version 2) |

## Tilting needs https

Everything is built and tested with simulated sensor data; only the connection is missing. It has not been changed: these are the ways, for the host to choose from. In each, joining over `http` without tilting stays as it is.

| Way | On an iPhone | On Android | For and against |
|---|---|---|---|
| **1. A domain name of your own** that points to the computer's local address, with an ordinary certificate (Let's Encrypt, proved through DNS) | nothing | nothing | No warnings and no steps for players. You need a domain (some euros a year), a renewal every few months, and once an internet connection for it. Some routers refuse names that point into the home network; that can be allowed there |
| **2. A certificate authority of its own**, made on this computer | Open the file, *Settings > Profile downloaded > Install*, then *Settings > General > About > Certificate Trust Settings*: switch it on | *Settings > Security > Encryption & credentials > Install a certificate > CA certificate > Install anyway*; the names differ by maker | Works without internet. But each player gives the authority trust for all websites; safe only if its key is destroyed right after signing. A new computer address needs a new round. Too much to ask of a guest |
| **3. A self-signed certificate**, warning accepted | *Show details > visit this website* | *Advanced > Proceed* | Quick. But it teaches people to click warnings away, nobody can tell the real computer from another one, and whether an iPhone then accepts the WebSocket (`wss`) has to be tried on a real one |
| **4. A tunnel** through a service on the internet | nothing | nothing | The match would leave the house, needs internet and an outside company, and opens a way in. Against what this mode is for |

Recommended: **1**, as an option of the server (`--phone-cert`, `--phone-key`, `--phone-name`), next to `http`. Without a domain: stay with `http` and two fingers.

## Limits

* One room at a time. Not over the internet.
* Browsers keep a phone's screen awake only on `https`, which a local address does not have. While you play, your touches keep it on; in the lobby it may go dark. After that the phone comes back to its seat by itself.
* iPhones have no full screen for web pages.
* Walls become known as whole blocks, not side by side.
* A saved replay of *Player v SLAI* holds the player's input but not SLAI's answers, so it cannot be repeated from the file alone. There is no screen that plays replays.

## Evidence

Run on 2026-12-24 on Linux with Node 22, Python 3.13 and Chromium, two processor cores and no graphics card.

* `tests/drive.test.ts`, `tests/cameras.test.ts`: the stick from six headings, backing up, trembling thumbs, gaps in the Wi-Fi; every change from one camera to another; the followed soldier's death; no hidden unit in any camera; tilting in both landscape directions.
* `node tests/e2e/phone3d.mjs`: in all three modes, 2D and 3D on the phone in every camera and on the host's screen; a phone that is too slow.
* `node tests/e2e/cameras.mjs`: in all three modes, on emulated touch phones: the stick held while the cameras change, firing meanwhile, following, first person, tilting with simulated sensor data, refused permission, no https, a phone that is too slow. Every message to every phone is compared with what its team sees.

* `tests/phones.test.ts`: two human teams, old and new replays, whole matches on all six maps with every message to each phone checked against the match, and matches in which everything about the hidden units is changed: the phone's message, and the picture, sound and camera of Shared sight, stay the same to the last character.
* `tests_py/test_ws.py`, `test_phones.py`, `test_qr.py`: over real connections.
* `npm run test:e2e`: one host and emulated touch phones in Chromium: a full *Player v Player* match from the code to the rematch, *Player v NPC*, *Player v SLAI* (built-in agents), lost connections and a seat given away.
* `node tests/e2e/measure.mjs`, 50 v 50 soldiers, everything on one computer, so without Wi-Fi:

| 2D host screen, median of each run | Before the cameras | Now |
|---|---|---|
| Touch to a drawn picture on the host | 14 - 34 ms | 16 - 39 ms |
| Touch and back to a drawn picture on the phone, map that turns (default) | | 142 - 162 ms |
| The same, map that does not turn | 114 - 123 ms | 127 - 134 ms |
| Time between pictures on the host | 18 - 22 ms | 18 - 25 ms |
| A picture of the state | 2.2 KB | 2.2 KB |

Two runs each (one for the map that does not turn, now), one after the other, both views of the big screen. These are not the figures of an earlier test computer (67 - 72 ms back to the phone). Everything runs on two processor cores that also have to paint what a phone's
graphics chip paints, and a turned map is more to paint. The phone's own calculations are small: 1 ms for a map, 4 to 6 ms for first person. First person came to 4 to 6 pictures a second there, all of it painting without graphics hardware; it says nothing about a phone, except that the phone's speed check then takes first person away, as it should.

**Not shown:** real phones, and with them first person's real speed, a real motion sensor and how the stick feels in the hand; a real Wi-Fi network, Safari, Firefox and Windows; *Player v SLAI* with the real SLAI agents; and the frame rate of the 3D host screen, because the test computer has no graphics card. To measure it on yours: `HEADED=1 node tests/e2e/measure.mjs 3d`.

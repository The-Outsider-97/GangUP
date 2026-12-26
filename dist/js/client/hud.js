import { MAX_SOLDIERS, SPRINT, STREAK, ticksToSec } from '../engine/constants.js';
import { formatWaveArithmetic, phaseOf } from './hudModel.js';
import { TEAM_NAME } from './view.js';
/** Conflict-free map, GDD 15.1 (shown in the menu and the pause screen). */
export const KEY_HELP = [
    ['W / S / A / D', 'Forward / backward / rotate left / rotate right'],
    ['Shift (hold) + W', `Sprint forward for up to ${ticksToSec(SPRINT.duration)} s, then ${ticksToSec(SPRINT.cooldown)} s of rest; meanwhile your shield is ${Math.round(100 - 100 * SPRINT.shield)} % weaker`],
    ['Left click (hold)', 'Rifle fire, or Wide Swipe with the sword'],
    ['Shift + left click', 'Focused Thrust (sword equipped)'],
    ['Tab / R', 'Switch rifle ↔ sword / reload rifle'],
    ['Q / E', 'Defensive / Offensive global stance'],
    ['1 – 9', 'Select numbered squad'],
    ['Ctrl (⌘) + click / drag', 'Select soldier / several soldiers'],
    ['Shift + 1 – 9', 'Create or replace that squad from the selection'],
    ['Right click terrain', 'Squad selected: move to point (Shift = set rally point)'],
    ['Right click enemy', 'Squad selected, enemy currently visible: set target'],
    ['F, then right click ally', 'Follow that ally'],
    ['L, then right click member', 'Set squad leader'],
    ['Z / X / C / V', 'Doctrine: Defend / Press / Harass / Disengage'],
    ['H / G', 'Hold position / cycle Compact → Line → Spread'],
    ['T', 'Switch between 2D and 3D at any moment'],
    ['B', 'Next camera: whole arena, follow and turn, follow without turning, first person'],
    ['P', 'First person and back (3D)'],
    ['N / Shift + N · J', 'Camera: follow the selected soldier, then the next / previous one · back to your Main. You go on driving the Main'],
    ['Right button (hold) + move', '3D, in every camera: turn and tilt it. All the way round behind a unit, 60° to either side over the arena and in first person. A short right click gives the order'],
    ['Mouse wheel', 'Zoom (not over the whole arena or in first person)'],
    ['Mouse, first person', 'Click the picture: the mouse turns your Main (Esc frees it), a right click orders to the yellow dot'],
    ['Small map (3D)', 'Right click and Ctrl + drag work on it as in 2D'],
    ['Esc / Space', 'Cancel targeting or open menu / pause'],
    ['M', 'Mute / unmute all sound'],
];
function el(id) {
    const e = document.getElementById(id);
    if (!e)
        throw new Error('missing element #' + id);
    return e;
}
/** A player's name inside markup. */
export const text = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const f1 = (n) => n.toFixed(1);
/** Who plays a team and how well its decisions are served: policy, mean latency, share answered by the scripted fallback. */
export function controllerLine(d) {
    if (!d)
        return 'Player';
    if (d.cfg.mode === 'baseline')
        return 'NPC (scripted)';
    const s = d.stats, share = s.decisions ? Math.round((100 * s.fallbackDecisions) / s.decisions) : 0;
    return `SLAI${s.degraded ? ' (offline: scripted fallback)' : ''} · ${s.avgLatencyMs.toFixed(0)} ms · fallback ${share} %`;
}
export class Hud {
    last = '';
    e = {
        bHp: el('b-hp'), tHp: el('t-hp'), bSh: el('b-sh'), tSh: el('t-sh'), bonus: el('tag-bonus'), dead: el('tag-dead'), bSprint: el('b-sprint'), tSprint: el('t-sprint'),
        mode: el('t-mode'), ammo: el('t-ammo'), bStrain: el('b-strain'), tStrain: el('t-strain'), reload: el('tag-reload'), overload: el('tag-overload'),
        stDef: el('st-def'), stOff: el('st-off'), soldiers: el('t-soldiers'), seen: el('t-seen'),
        wave: el('t-wave'), waveBase: el('t-wavebase'), waveLog: el('t-wavelog'), supply: el('t-supply'),
        pips: el('pips'), streak: el('t-streak'), estreak: el('t-estreak'),
        phase: el('t-phase'), time: el('t-time'), enemy: el('t-enemy'), slai: el('t-slai'),
        last: el('laststand'), squads: el('squads'), hint: el('mode-hint'), toasts: el('toasts'),
    };
    cards = [];
    constructor() {
        for (let i = 1; i <= 9; i++) {
            const d = document.createElement('div');
            d.className = 'card empty';
            d.dataset.slot = String(i);
            this.e.squads.appendChild(d);
            this.cards.push(d);
        }
        for (let i = 0; i < STREAK.kills; i++)
            this.e.pips.appendChild(document.createElement('b'));
    }
    /** Which team is followed (spectators only): the switch, and one team's panels or both teams' table. */
    following(view) {
        el('follow').classList.toggle('hidden', !view.spectating || view.neutral !== null);
        for (const b of document.querySelectorAll('[data-follow]'))
            b.setAttribute('aria-pressed', String(b.dataset.follow === view.follow));
        this.names = [view.name(0), view.name(1)];
        for (const e of [el('hud'), this.e.squads]) {
            e.classList.toggle('both', view.both);
            e.classList.toggle('shared', view.shared);
        }
        el('t-versus').textContent = `${this.names[0]} v ${this.names[1]}`;
        document.querySelector('#c-main .label').textContent = view.spectating && view.single !== null ? `Main · ${TEAM_NAME[view.single]}` : 'Main';
        for (const c of this.cards)
            delete c.dataset.k;
    }
    names = [TEAM_NAME[0], TEAM_NAME[1]];
    /** What both players may know: who plays, and the time. Everything else belongs to one of them. */
    updateShared(ticks) {
        this.clock({ time: ticksToSec(ticks), phase: phaseOf(ticks) });
        this.e.enemy.textContent = this.e.slai.textContent = '';
        this.e.last.classList.add('hidden');
    }
    /** Both teams at once, with neutral words. */
    updateBoth(models, directors) {
        const e = this.e, first = models[0];
        const line = (h, team) => {
            const s = h.streak;
            const cells = [text(this.names[team]), h.main.alive ? `${Math.ceil(h.main.hp)} / ${h.main.hpMax} HP` : 'defeated', `${Math.ceil(h.main.shield)} / ${h.main.shieldMax}`, `${h.soldiers} / ${MAX_SOLDIERS}`,
                `${f1(h.nextWave)} s (${h.nextWaveBase})`, s.active ? `active ${f1(s.activeLeft)} s` : s.cooldownLeft > 0 ? `cooldown ${f1(s.cooldownLeft)} s` : `${s.kills} / ${s.need} kills`,
                controllerLine(directors.find((d) => d.team === team))];
            return `<tr class="t${team}">${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
        };
        el('t-duel').innerHTML = line(models[0], 0) + line(models[1], 1);
        this.clock(first);
        e.enemy.textContent = first.pickupOnMap ? 'Supply pickup is on the map' : `Next supply in ${f1(first.supplyIn)}s`;
        e.slai.textContent = '';
        const stands = [0, 1].filter((t) => models[t].lastStand.own !== null).map((t) => `${this.names[t]} LAST STAND ${f1(models[t].lastStand.own)}s`);
        e.last.classList.toggle('hidden', !stands.length);
        e.last.classList.remove('good');
        if (stands.length)
            e.last.textContent = stands.join(' · ');
    }
    clock(h) {
        this.e.phase.textContent = `${h.phase} phase`;
        this.e.time.textContent = `${Math.floor(h.time / 60)}:${String(Math.floor(h.time % 60)).padStart(2, '0')}`;
    }
    update(h, selectedSquad, director, opponent, enemy = 'Enemy') {
        const e = this.e;
        const m = h.main;
        e.bHp.style.width = `${Math.max(0, (100 * m.hp) / m.hpMax)}%`;
        e.tHp.textContent = `HP ${Math.ceil(m.hp)} / ${m.hpMax}`;
        e.bHp.style.background = m.hp / m.hpMax > 0.4 ? '#3ddc84' : m.hp / m.hpMax > 0.1 ? '#facc15' : '#ff5d5d';
        e.bSh.style.width = `${Math.max(0, (100 * m.shield) / m.shieldMax)}%`;
        e.tSh.textContent = `Shield ${Math.ceil(m.shield)} / ${m.shieldMax}`;
        const run = m.sprint, bar = e.bSprint.parentElement;
        e.bSprint.style.width = `${100 * (run.rest ? 1 - run.rest / ticksToSec(SPRINT.cooldown) : run.left / ticksToSec(SPRINT.duration))}%`;
        e.tSprint.textContent = run.rest ? `Sprint in ${f1(run.rest)} s` : `Sprint ${f1(run.left)} s`;
        bar.classList.toggle('rest', run.rest > 0);
        bar.classList.toggle('on', run.running);
        e.bonus.classList.toggle('hidden', !m.shieldBonus);
        e.dead.classList.toggle('hidden', m.alive);
        e.mode.textContent = m.mode === 'rifle' ? 'RIFLE' : 'SWORD';
        e.ammo.innerHTML = `<small>${m.mag} / ${m.reserve}</small>`;
        e.bStrain.style.width = `${(100 * m.strain) / m.strainMax}%`;
        e.tStrain.textContent = `Strain ${Math.round(m.strain)}`;
        e.reload.classList.toggle('hidden', !m.reloading);
        e.overload.classList.toggle('hidden', m.overloadLeft <= 0);
        e.overload.textContent = `OVERLOAD ${f1(m.overloadLeft)}s`;
        e.stDef.classList.toggle('on', h.stance === 'defensive');
        e.stOff.classList.toggle('on', h.stance === 'offensive');
        e.soldiers.textContent = String(h.soldiers);
        e.seen.textContent = `· ${h.enemySoldiersVisible} enemy soldiers in view`;
        e.wave.textContent = `Wave in ${f1(h.nextWave)}s`;
        e.waveBase.textContent = ` · base ${h.nextWaveBase}`;
        e.waveLog.textContent = h.lastWave.length ? `Last: ${formatWaveArithmetic(h.lastWave[0])}` : 'No wave yet (first at 20 s)';
        e.supply.textContent = h.pickupOnMap ? 'Supply pickup is on the map' : `Next supply in ${f1(h.supplyIn)}s`;
        const s = h.streak;
        e.pips.classList.toggle('active', s.active);
        [...e.pips.children].forEach((c, i) => c.classList.toggle('on', i < s.kills));
        e.streak.textContent = s.active
            ? `ACTIVE ${f1(s.activeLeft)}s: +${STREAK.shieldBonus} shield, +1 wave`
            : s.cooldownLeft > 0
                ? `Cooldown ${f1(s.cooldownLeft)}s`
                : s.kills > 0
                    ? `${s.kills}/${s.need} kills · window ${f1(s.windowLeft)}s`
                    : `${s.need} kills in ${ticksToSec(STREAK.window)} s starts a streak`;
        e.estreak.textContent = s.enemyActive ? `Enemy streak ${f1(s.enemyActiveLeft)}s: −1 to your waves` : '';
        this.clock(h);
        e.enemy.textContent = h.enemyMain ? `${enemy} Main in view: HP ${Math.ceil(h.enemyMain.hp)} · shield ${Math.ceil(h.enemyMain.shield)}` : `${enemy} Main not in view`;
        if (director) {
            const st = director.stats;
            e.slai.textContent = st.degraded ? `${opponent}: fallback (offline)` : `${opponent}: ${st.lastPolicy} · ${st.avgLatencyMs.toFixed(1)} ms`;
            e.slai.style.color = st.degraded ? '#ffb020' : '';
        }
        else
            e.slai.textContent = '';
        const ls = h.lastStand;
        const txt = ls.own !== null ? `LAST STAND ${f1(ls.own)}s` : ls.enemy !== null ? `${enemy.toUpperCase()} LAST STAND ${f1(ls.enemy)}s` : '';
        e.last.classList.toggle('hidden', !txt);
        e.last.classList.toggle('good', ls.own === null && ls.enemy !== null);
        if (txt)
            e.last.textContent = txt;
        for (let i = 0; i < 9; i++)
            this.card(this.cards[i], h.squads[i], selectedSquad === i + 1);
    }
    card(d, c, sel) {
        const html = c.size
            ? `<div class="hd"><span class="no">${c.slot}</span><span>${c.size} <small>${c.status}</small>${c.activity === 'engaged' ? '<span class="badge eng">ENGAGED</span>' : ''}${c.activity === 'retreating' ? '<span class="badge ret">RETREAT</span>' : ''}${c.blocked ? '<span class="badge">BLOCKED</span>' : ''}</span></div>` +
                `<div class="hp"><i style="width:${c.hpPct}%"></i></div>` +
                `<div class="ln"><b>${c.doctrine}</b> · ${c.formation}</div>` +
                `<div class="ln">${c.objective}</div>` +
                `<div class="ln">target: ${c.target}</div>`
            : `<div class="hd"><span class="no">${c.slot}</span><span class="ln">empty</span></div><div class="ln">Ctrl-select, then Shift+${c.slot}</div>`;
        const key = html + sel;
        if (d.dataset.k !== key) {
            d.dataset.k = key;
            d.innerHTML = html;
            d.className = `card ${c.size ? c.status : 'empty'}${sel ? ' sel' : ''}`;
        }
    }
    hint(text) {
        this.e.hint.classList.toggle('hidden', !text);
        if (text)
            this.e.hint.textContent = text;
    }
    toast(text, kind = 'info') {
        const t = document.createElement('div');
        t.className = `toast ${kind === 'info' ? '' : kind}`;
        t.textContent = text;
        this.e.toasts.appendChild(t);
        while (this.e.toasts.children.length > 6)
            this.e.toasts.firstChild?.remove();
        setTimeout(() => t.remove(), 5600);
    }
    reset() {
        this.last = '';
        this.e.toasts.innerHTML = '';
        for (const c of this.cards)
            delete c.dataset.k;
    }
}
export function fillKeyTables() {
    for (const id of ['keys-menu', 'keys-pause']) {
        const t = document.getElementById(id);
        if (!t)
            continue;
        t.innerHTML = KEY_HELP.map(([k, d]) => `<tr><td><kbd>${k}</kbd></td><td>${d}</td></tr>`).join('');
    }
}
//# sourceMappingURL=hud.js.map
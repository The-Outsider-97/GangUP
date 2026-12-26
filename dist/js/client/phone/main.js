/** The page a player opens on their phone: the code and a name, the lobby, then the match. It shows what the host sends and tells the host what the fingers do; it never works
 *  out anything of the match itself. */
import { MAX_SOLDIERS, STREAK, SWORD, ticksToSec } from '../../engine/constants.js';
import { ACTIVITIES, DOCTRINES, FORMATIONS, MODE_NAME, TEAM_LABEL, VIEW_TEXT, parseControls } from '../phones/protocol.js';
import { CAMERA_LABEL } from '../cameras.js';
import { Drive } from '../drive.js';
import { PhoneLink } from './link.js';
import { PhoneMap } from './map.js';
import { Timeline } from './timeline.js';
import { TILT, TILT_TEXT } from './tilt.js';
import { MapTouch, stick, unitAt } from './touch.js';
import { Viewer } from './viewer.js';
const $ = (id) => document.getElementById(id);
function make(tag, attributes = {}, ...content) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attributes))
        e.setAttribute(k, v);
    e.append(...content);
    return e;
}
const button = (text, act, cls = '') => { const b = make('button', { type: 'button', class: cls }, text); b.addEventListener('click', act); return b; };
const remembered = () => { try {
    return localStorage.getItem('gangup.name') ?? '';
}
catch {
    return '';
} };
const remember = (name) => { try {
    localStorage.setItem('gangup.name', name);
}
catch { /* asked again next time */ } };
const link = new PhoneLink(), map = new PhoneMap($('map')), time = new Timeline(), viewer = new Viewer(map, $('view3d'));
/** The same sums the host does with the stick, for the arrow on the map. */
const drive = new Drive();
let room = null;
let playing = false, ended = false, online = true;
let selecting = false, rally = false, menu = false;
let paused = '', resumeAt = 0;
/** For automated tests and measurements. */
const stats = { back: [], pictures: 0, states: 0 };
const waiting = new Map();
// ====================================================================== joining
function card(...content) {
    document.body.classList.remove('playing');
    $('play').classList.add('hidden');
    $('gate').classList.remove('hidden');
    $('card').replaceChildren(...content);
}
function form(message = '') {
    room = null;
    stopPlay();
    const code = make('input', { class: 'code', maxlength: '4', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': 'Code', enterkeyhint: 'next', id: 'f-code' });
    const name = make('input', { maxlength: '16', autocomplete: 'nickname', enterkeyhint: 'go', id: 'f-name', value: remembered() });
    const note = make('p', { class: 'note', role: 'alert' }, message), go = make('button', { type: 'submit', class: 'primary' }, 'Join');
    const f = make('form', { novalidate: '' }, make('h2', {}, 'Join the match'), make('label', {}, 'Code on the big screen', code), make('label', {}, 'Your name', name), go, note, make('p', { class: 'dim' }, 'This connection is not encrypted: play only on a network you trust.'));
    code.addEventListener('input', () => { const v = code.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); if (v !== code.value)
        code.value = v; if (v.length === 4 && !name.value)
        name.focus(); });
    f.addEventListener('submit', (e) => {
        e.preventDefault();
        if (code.value.length !== 4) {
            note.textContent = 'Enter the 4 characters shown on the big screen.';
            code.focus();
            return;
        }
        if (!name.value.trim()) {
            note.textContent = 'Enter a name.';
            name.focus();
            return;
        }
        go.disabled = true;
        note.textContent = '';
        fetch('/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: code.value, name: name.value }) })
            .then(async (r) => { const j = (await r.json()); if (!r.ok)
            throw new Error(j.text ?? 'That did not work.'); remember(name.value.trim()); connect(); })
            .catch((error) => { note.textContent = error instanceof TypeError ? 'The host cannot be reached. Is this phone on the same Wi-Fi?' : error.message; go.disabled = false; });
    });
    card(f);
}
function connect() { card(make('p', {}, 'Joining …')); link.start(); }
const GONE = {
    removed: 'The host removed you from the match.', replaced: 'You were away for too long: the host gave your seat to another phone.', left: '', closed: 'The host has closed GangUP. The match is over.',
    unknown: 'Your seat is not there any more. Join again with the code.',
};
// ====================================================================== the lobby
const MODES = [['pvn', 'Against the scripted computer player'], ['pvs', 'Against SLAI'], ['pvp', 'Two phones against each other']];
function wide() {
    void document.documentElement.requestFullscreen?.().then(() => screen.orientation.lock?.('landscape')).catch(() => { });
    void navigator.wakeLock?.request('screen').catch(() => { });
}
let said = ''; // the last thing the lobby had to say: it stays until the player does something
function lobby(news = '') {
    if (news)
        said = news;
    const r = room;
    if (!r)
        return;
    const me = r.players[r.team], other = r.players[1 - r.team], pvp = r.mode === 'pvp';
    const people = make('ul', { class: 'people' }, ...r.players.map((p, t) => {
        const foe = r.mode === 'pvn' ? 'NPC' : r.mode === 'pvs' ? 'SLAI' : pvp ? 'waiting for the second phone' : '…';
        return make('li', { class: `t${t}` }, make('b', {}, `${TEAM_LABEL[t]}: `), p ? `${p.name}${p === me ? ' (you)' : ''}` : foe, p ? make('span', { class: 'dim' }, !p.online ? ' · connection lost' : p.ready ? ' · ready' : ' · not ready') : '');
    }));
    const content = [make('h2', {}, `You are ${TEAM_LABEL[r.team]}`)];
    if (r.leader)
        content.push(make('div', { class: 'modes' }, ...MODES.map(([m, about]) => { const b = button(MODE_NAME[m], () => { said = ''; link.say({ t: 'mode', mode: m }); }, r.mode === m ? 'on' : ''); b.append(make('small', {}, about)); b.disabled = m !== 'pvp' && !!other; return b; })));
    else
        content.push(make('p', {}, r.mode ? MODE_NAME[r.mode] : 'The first player is choosing the mode …'));
    content.push(people);
    if (r.info.map)
        content.push(make('p', { class: 'dim' }, `Map: ${r.info.map}${r.info.difficulty ? ` · ${r.info.difficulty}` : ''}`));
    if (pvp && r.info.view)
        content.push(make('p', { class: 'seen' }, VIEW_TEXT[r.info.view]));
    if (r.mode)
        content.push(button(me?.ready ? 'Not ready after all' : 'Ready', () => { said = ''; if (!me?.ready)
            wide(); link.say({ t: 'ready', on: !me?.ready }); }, me?.ready ? '' : 'primary'));
    content.push(make('p', { class: 'note', role: 'status' }, !online ? 'The connection to the host was lost. Trying again …' : said || (me?.ready ? 'Waiting for the host to start.' : '')), button('Leave', () => link.say({ t: 'leave' })));
    card(...content);
}
// ====================================================================== the match
function stopPlay() { playing = ended = false; paused = ''; resumeAt = 0; menu = selecting = rally = false; link.play(false); time.clear(); drive.rest(); viewer.end(); $('views').classList.add('hidden'); }
function begin(m) {
    stopPlay();
    playing = true;
    map.reset();
    map.size = m.size;
    map.zone = m.zone;
    map.supply = m.supply;
    map.side = m.side;
    controls(m.controls);
    $('notes').replaceChildren();
    $('orders').classList.add('hidden');
    document.body.classList.add('playing');
    $('gate').classList.add('hidden');
    $('play').classList.remove('hidden');
    link.play(true);
    resize();
    viewer.begin();
    views();
    cover();
}
function controls(c) {
    const p = parseControls(c);
    document.body.classList.toggle('lefty', p.side === 'right');
    document.documentElement.style.setProperty('--k', String({ s: 0.85, m: 1, l: 1.2 }[p.size]));
}
function resize() {
    const c = $('map');
    map.resize(Math.max(1, c.clientWidth), Math.max(1, c.clientHeight), devicePixelRatio || 1);
    map.top = $('top').offsetTop + $('top').offsetHeight;
}
/** After the match: the next one begins when every player wants it, or when the host starts it. The seat stays, so nobody needs the code. */
function again() {
    const r = room, me = r?.players[r.team], other = r?.mode === 'pvp' ? r.players[1 - r.team] : undefined; // undefined: against the computer
    const alone = other === null, text = alone ? 'The other player has left. The host can let another one in.' : other && !other.online ? `${other.name} lost the connection.` : me?.ready ? (other ? `Waiting for ${other.name} …` : 'Starting …') : other?.ready ? `${other.name} wants to play again.` : '';
    const go = button(me?.ready ? 'Not now' : 'Play again', () => link.say({ t: 'ready', on: !me?.ready }), me?.ready ? '' : 'primary');
    return [make('p', { role: 'status' }, text), ...(alone ? [] : [go]), button('Leave', () => leave())];
}
function leave() {
    const box = $('cover').firstElementChild;
    box.replaceChildren(make('h2', {}, 'Leave the match?'), make('p', {}, 'To come back you need the code again.'), button('Leave', () => link.say({ t: 'leave' })), button('No, stay', () => cover(), 'primary'));
}
/** What lies over the match: a lost connection, a pause, the menu, the result. */
let over = null;
function cover() {
    const c = $('cover'), box = c.firstElementChild;
    let content = null;
    if (ended && over) {
        const e = over;
        content = [make('h2', {}, { win: 'Victory', lose: 'Defeat', draw: 'Draw' }[e.result]), make('p', { class: 'dim' }, `${e.reason} · ${Math.floor(e.seconds / 60)}:${String(e.seconds % 60).padStart(2, '0')}`),
            make('table', {}, ...e.stats.map(([k, v]) => make('tr', {}, make('td', {}, k), make('td', {}, String(v))))), ...again()];
    }
    else if (!online)
        content = [make('h2', {}, 'Connection lost'), make('p', {}, 'Trying to reach the host again. Your seat is kept.')];
    else if (menu)
        content = [make('h2', {}, 'Menu'), button('Back to the match', () => { menu = false; cover(); }, 'primary'), button('Full screen', () => { wide(); menu = false; cover(); }), button('Surrender', () => surrender())];
    else if (resumeAt)
        content = [make('h2', {}, 'Get ready'), make('p', {}, `The match goes on in ${Math.max(1, Math.ceil((resumeAt - performance.now()) / 1000))} …`)];
    else if (paused)
        content = [make('h2', {}, 'Paused'), make('p', {}, paused), button('Surrender', () => surrender())];
    c.classList.toggle('hidden', !content);
    if (content)
        box.replaceChildren(...content);
}
// ------------------------------------------------------------------ the camera: only this phone's business
function views() {
    const place = viewer.place, own = time.newest?.p ?? [], close = () => { $('views').classList.add('hidden'); };
    $('tail').classList.toggle('hidden', !place);
    $('t-place').textContent = place ? `Soldier ${place.at} / ${place.of}` : '';
    $('b-centre').classList.toggle('hidden', !viewer.aside);
    $('b-view').textContent = viewer.waiting ? '◉ Loading …' : '◉ View';
    $('b-look').textContent = viewer.other;
    $('b-look').classList.toggle('hidden', !!viewer.without);
    if ($('views').classList.contains('hidden'))
        return;
    const t = viewer.tilt.settings, state = viewer.sensor.state, no = viewer.sensor.hopeless;
    const slider = (label, key, r, step) => {
        const i = make('input', { type: 'range', min: String(r.min), max: String(r.max), step, value: String(t[key]), 'data-tilt': key });
        i.addEventListener('change', () => viewer.setTilt({ [key]: Number(i.value) }));
        return make('label', {}, label, i);
    };
    const tilt = viewer.view !== 'first' ? [] : no ? [make('p', {}, TILT_TEXT[no])] : [
        button(t.on && state !== 'off' ? 'Look by tilting: on' : 'Look by tilting: off', () => viewer.setTilt({ on: !(t.on && state !== 'off') }), t.on && state === 'on' ? 'on' : ''),
        ...(TILT_TEXT[state] ? [make('p', { role: 'status' }, TILT_TEXT[state])] : []),
        ...(state === 'on' ? [slider('Sensitivity', 'sensitivity', TILT.sensitivity, '0.1'), slider('Smoothing', 'smooth', TILT.smooth, '0.02')] : [])
    ];
    $('views').replaceChildren(...viewer.options.map((v) => { const b = button(CAMERA_LABEL[v], () => { viewer.choose(v); if (v !== 'first')
        close(); }, viewer.view === v ? 'on' : ''); b.dataset.camera = v; return b; }), button(own.length === 1 && !place ? 'Follow this soldier' : 'Follow a soldier', () => { watch(own[0]); close(); }, place ? 'on' : ''), ...(viewer.without ? [make('p', {}, viewer.without)] : []), ...(viewer.again ? [button(viewer.again, () => { viewer.retry(); close(); })] : []), ...tilt, button('Close', close));
}
/** Let the camera go with a soldier. No order is given: it does what it was told before. */
function watch(h) {
    if (selecting)
        choose(false);
    const me = time.newest?.u.find((u) => u[1]), near = h ?? [...(time.newest?.u ?? [])].filter((u) => !u[1]).sort((a, b) => Math.hypot(a[2] - (me?.[2] ?? 0), a[3] - (me?.[3] ?? 0)) - Math.hypot(b[2] - (me?.[2] ?? 0), b[3] - (me?.[3] ?? 0)))[0]?.[0];
    if (near === undefined || !viewer.follow(near))
        note('You have no soldiers to follow', 'warn');
}
viewer.onChange = views;
viewer.onNote = note;
function surrender() {
    const box = $('cover').firstElementChild;
    $('cover').classList.remove('hidden');
    box.replaceChildren(make('h2', {}, 'Give up the match?'), button('Surrender', () => { menu = false; link.act({ k: 'surrender' }); cover(); }), button('No, go on', () => { menu = false; cover(); }, 'primary'));
}
function note(text, kind = '') {
    const n = make('div', { class: kind }, text), all = $('notes');
    all.append(n);
    while (all.children.length > 3)
        all.firstElementChild?.remove();
    setTimeout(() => n.remove(), 3200);
}
function tell(v) {
    for (const e of v) {
        if (e[0] === 'wave')
            note(e[1] ? `${e[1]} soldiers have arrived` : 'No reinforcements this time', e[1] ? 'good' : 'warn');
        else if (e[0] === 'streak')
            note(e[1] ? `Kill streak! +${STREAK.shieldBonus} shield and +1 per wave` : 'Your streak has ended', 'gold');
        else if (e[0] === 'supply')
            note(e[1] === 'mine' ? `Supply: +${e[2]} rounds, +${e[4]} % health and shield, +${e[3]} soldier${e[3] === 1 ? '' : 's'}` : e[1] === 'there' ? 'Supply is at the centre' : 'The enemy Main took the supply', e[1] === 'theirs' ? 'warn' : 'good');
        else if (e[0] === 'overload' && e[3])
            note(`Sword overload: no sword for ${ticksToSec(SWORD.overload)} s`, 'bad');
        else if (e[0] === 'heal')
            note(`+${e[1]} health`, 'good');
        else if (e[0] === 'down' && e[4] && !e[3])
            note('The enemy Main is down', 'good');
    }
}
// ------------------------------------------------------------------ status and buttons
const squads = [];
let selectButton, ordersButton;
const set = (id, text, cls = '') => { const e = $(id); if (e.textContent !== text)
    e.textContent = text; if (e.className !== cls)
    e.className = cls; };
function hud(s) {
    const m = s.m;
    $('h-hp').style.width = `${(100 * m.hp) / m.hpMax}%`;
    $('h-hp').style.background = m.hp / m.hpMax > 0.4 ? '' : m.hp / m.hpMax > 0.1 ? '#b58a10' : '#c03030';
    set('h-hpt', `${Math.ceil(m.hp)}`);
    $('h-sh').style.width = `${(100 * m.shield) / m.shieldMax}%`;
    set('h-sht', `${Math.ceil(m.shield)}`);
    set('h-weapon', m.sword ? (m.overload > 0 ? `Overload ${m.overload.toFixed(1)}` : `Strain ${m.strain}`) : m.reloading ? 'Reloading' : `${m.mag} / ${m.reserve}`, m.overload > 0 || (m.sword ? m.strain >= 75 : m.mag <= 2) ? 'hot' : '');
    const breath = m.rest ? `REST ${Math.ceil(m.rest)} s` : `SPRINT ${m.breath.toFixed(1)} s`;
    if ($('h-sprint').textContent !== breath)
        $('h-sprint').textContent = breath;
    $('stick').classList.toggle('rest', m.rest > 0);
    set('h-stance', m.offensive ? 'Offensive' : 'Defensive');
    set('h-soldiers', `${m.soldiers} soldiers`);
    set('h-wave', `+${m.waveBase} in ${Math.ceil(m.wave)} s`);
    set('h-streak', m.streak === 1 ? `Streak ${Math.ceil(m.streakLeft)} s` : m.streak === 2 ? `Rest ${Math.ceil(m.streakLeft)} s` : `Kills ${m.kills}/${STREAK.kills}`, m.streak === 1 ? 'gold' : '');
    set('b-switch', m.sword ? 'Rifle' : 'Sword');
    set('b-stance', m.offensive ? 'Defend' : 'Attack');
    $('b-thrust').classList.toggle('hidden', !m.sword);
    $('b-reload').classList.toggle('hidden', !!m.sword);
    if (!$('b-fire').classList.contains('down'))
        set('b-fire', m.sword ? 'SWIPE' : 'FIRE');
    $('last').classList.toggle('hidden', m.lastStand < 0);
    if (m.lastStand >= 0)
        set('last', `LAST STAND ${Math.ceil(m.lastStand)} s`);
    $('squads').classList.toggle('assign', selecting);
    squads.forEach((b, i) => {
        const q = s.q[i], key = q ? `${q.n}/${q.hp}/${q.a}/${s.s === i + 1}` : `0/${s.s === i + 1}`;
        if (b.dataset.key === key)
            return;
        b.dataset.key = key;
        b.className = `${s.s === i + 1 ? 'on ' : ''}${q ? (ACTIVITIES[q.a] === 'engaged' ? 'eng' : ACTIVITIES[q.a] === 'retreating' ? 'ret' : '') : 'empty'}`;
        const bar = make('b');
        bar.style.width = `${q ? q.hp : 0}%`;
        b.replaceChildren(String(i + 1), make('small', {}, q ? `${q.n}` : '-'), ...(q ? [make('i', {}, bar)] : []));
        b.setAttribute('aria-label', `Squad ${i + 1}${q ? `, ${q.n} soldiers` : ', empty'}`);
    });
    selectButton.classList.toggle('sel', selecting);
    selectButton.textContent = selecting && s.p.length ? `${s.p.length} ✓` : 'Select';
    ordersButton.disabled = !s.s || !s.q[s.s - 1];
    if (ordersButton.disabled)
        $('orders').classList.add('hidden');
    orders(s);
    const hint = selecting ? (s.p.length ? 'Tap a squad number to make that squad' : 'Tap soldiers, or draw a box around them') : rally ? 'Tap where the squad should gather' : s.w === 1 ? 'Tap the ally to follow' : s.w === 2 ? 'Tap a member to lead the squad' : '';
    $('hint').classList.toggle('hidden', !hint);
    if (hint)
        $('hint').firstElementChild.textContent = hint;
    $('b-main').classList.toggle('hidden', !map.away || viewer.in3d);
    $('b-watch').classList.toggle('hidden', !(selecting && s.p.length === 1));
    if ($('b-centre').classList.contains('hidden') === viewer.aside)
        views();
    if (viewer.place)
        set('t-place', `Soldier ${viewer.place.at} / ${viewer.place.of}`);
}
let ordersKey = '';
function orders(s) {
    const q = s.s ? s.q[s.s - 1] : 0;
    if (!q || $('orders').classList.contains('hidden')) {
        ordersKey = '';
        return;
    }
    const key = `${s.s}/${q.d}/${q.f}/${q.ho}/${q.fo !== undefined}`;
    if (key === ordersKey)
        return;
    ordersKey = key;
    const close = () => { $('orders').classList.add('hidden'); };
    $('orders').replaceChildren(...DOCTRINES.map((d, i) => button(d, () => link.act({ k: 'doctrine', v: i }), q.d === i ? 'on' : '')), ...FORMATIONS.map((f, i) => button(f, () => link.act({ k: 'formation', v: i }), q.f === i ? 'on' : '')), button('Hold', () => { link.act({ k: 'hold' }); close(); }, q.ho ? 'on' : ''), button('Follow', () => { link.act({ k: 'follow' }); close(); }, q.fo !== undefined ? 'on' : ''), button('Leader', () => { link.act({ k: 'leader' }); close(); }), button('Rally', () => { rally = true; close(); }), button('Close', close));
}
function choose(on) { selecting = on; rally = false; touch.boxes = on; map.box = null; link.act({ k: 'none' }); $('orders').classList.add('hidden'); }
// ------------------------------------------------------------------ fingers
const touch = new MapTouch({
    tap(px, py) {
        const now = time.at(performance.now()), p = viewer.toWorld(px, py);
        if (!now || !p || ended || paused)
            return;
        const s = now.state, inside = p.x >= 0 && p.y >= 0 && p.x <= map.size[0] && p.y <= map.size[1];
        if (selecting) {
            const u = unitAt(now.own, p.x, p.y, viewer.reach, true);
            if (u !== null)
                link.act({ k: 'pick', u, add: true });
            return;
        }
        if (s.w) {
            const u = unitAt(now.own, p.x, p.y, viewer.reach);
            if (u !== null)
                link.act({ k: 'unit', u });
            else
                note('Tap one of your own units', 'warn');
            return;
        }
        if (rally) {
            if (inside) {
                link.act({ k: 'ground', ...round(p), rally: true });
                rally = false;
            }
            return;
        }
        const foe = unitAt(now.seen, p.x, p.y, viewer.reach);
        if (foe !== null)
            link.act({ k: 'unit', u: foe });
        else if (inside)
            link.act({ k: 'ground', ...round(p), rally: false });
    },
    look(dx, dy, zoom, cx, cy) { viewer.look(dx, dy, zoom, cx, cy); },
    box(b, done) {
        map.box = done ? null : b;
        if (!b || !done)
            return;
        const lx = Math.min(b.x0, b.x1), hx = Math.max(b.x0, b.x1), ly = Math.min(b.y0, b.y1), hy = Math.max(b.y0, b.y1);
        const inside = (time.at(performance.now())?.own ?? []).filter((u) => { const p = u[1] ? null : viewer.toScreen(u[2], u[3]); return !!p && p.x >= lx && p.x <= hx && p.y >= ly && p.y <= hy; }).map((u) => u[0]);
        if (inside.length)
            link.act({ k: 'units', u: inside.slice(0, MAX_SOLDIERS), add: true });
    },
});
const round = (p) => ({ x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 });
function bind() {
    const canvas = $('map'), st = $('stick'), knob = st.firstElementChild;
    canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); $('orders').classList.add('hidden'); $('views').classList.add('hidden'); touch.down(e.pointerId, e.clientX, e.clientY, performance.now()); });
    canvas.addEventListener('pointermove', (e) => touch.move(e.pointerId, e.clientX, e.clientY));
    canvas.addEventListener('pointerup', (e) => touch.up(e.pointerId, performance.now()));
    canvas.addEventListener('pointercancel', (e) => touch.cancel(e.pointerId));
    let finger = -1, push = 0, x0 = 0, y0 = 0, half = 1; // the stick's middle is where the thumb comes down, so only the way it is dragged counts
    const steer = (e) => {
        const dx = e.clientX - x0, dy = e.clientY - y0, l = Math.max(1, Math.hypot(dx, dy) / half), at = stick(dx, dy, half, innerHeight - y0);
        if (at)
            link.hold(at.angle, at.power, at.sprint);
        else
            link.hold(null);
        drive.set(push, at?.angle ?? null, at?.power ?? 0, at?.sprint ?? false, time.at(performance.now())?.own.find((u) => u[1])?.[4] ?? 0);
        st.classList.toggle('sprint', !!at?.sprint && !drive.backing);
        knob.style.transform = `translate(${dx / l}px, ${dy / l}px)`;
    };
    const letGo = (e) => { if (e && e.pointerId !== finger)
        return; finger = -1; link.hold(null); drive.rest(); st.classList.remove('sprint'); st.style.transform = knob.style.transform = ''; };
    st.addEventListener('pointerdown', (e) => {
        if (finger >= 0)
            return;
        finger = e.pointerId;
        push = link.touch();
        st.setPointerCapture(e.pointerId);
        const r = st.getBoundingClientRect();
        half = r.width / 2;
        x0 = e.clientX;
        y0 = e.clientY;
        st.style.transform = `translate(${x0 - r.left - half}px, ${y0 - r.top - half}px)`;
        steer(e);
    });
    st.addEventListener('pointermove', (e) => { if (e.pointerId === finger)
        steer(e); });
    st.addEventListener('pointerup', letGo);
    st.addEventListener('pointercancel', letGo);
    /** A button that acts when it is touched, not when it is let go, and that does not care about other fingers. */
    const press = (id, down, up) => {
        const b = $(id);
        b.addEventListener('pointerdown', (e) => { e.preventDefault(); b.setPointerCapture(e.pointerId); b.classList.add('down'); down(); });
        for (const k of ['pointerup', 'pointercancel'])
            b.addEventListener(k, () => { b.classList.remove('down'); up?.(); });
        b.addEventListener('click', (e) => { if (e.detail === 0) {
            down();
            up?.();
        } }); // a keyboard or a screen reader
    };
    press('b-fire', () => link.press(1), () => link.press(0));
    press('b-thrust', () => link.press(2), () => link.press(0));
    press('b-switch', () => link.act({ k: 'switch' }));
    press('b-reload', () => link.act({ k: 'reload' }));
    press('b-stance', () => link.act({ k: 'stance', v: time.newest?.m.offensive ? 0 : 1 }));
    $('b-main').addEventListener('click', () => map.camera.back());
    $('b-view').addEventListener('click', () => { $('orders').classList.add('hidden'); $('views').classList.toggle('hidden'); views(); });
    $('b-look').addEventListener('click', () => viewer.toggle3D());
    $('b-watch').addEventListener('click', () => watch(time.newest?.p[0]));
    $('t-prev').addEventListener('click', () => viewer.step(-1));
    $('t-next').addEventListener('click', () => viewer.step(1));
    $('t-home').addEventListener('click', () => viewer.home());
    $('b-centre').addEventListener('click', () => { viewer.centre(); views(); });
    $('b-menu').addEventListener('click', () => { menu = true; cover(); });
    $('b-cancel').addEventListener('click', () => { if (selecting)
        choose(false);
    else if (rally)
        rally = false;
    else
        link.act({ k: 'cancel' }); });
    for (let i = 1; i <= 9; i++) {
        const b = make('button', { type: 'button', 'data-squad': String(i) }, String(i));
        b.addEventListener('pointerdown', () => {
            if (selecting) {
                if (time.newest?.p.length) {
                    link.act({ k: 'assign', v: i });
                    selecting = touch.boxes = false;
                }
                else
                    note('Select soldiers first', 'warn');
                return;
            }
            rally = false;
            if (time.newest?.s === i && time.newest.q[i - 1])
                $('orders').classList.toggle('hidden');
            else {
                link.act({ k: 'squad', v: i });
                $('orders').classList.add('hidden');
            }
        });
        squads.push(b);
    }
    selectButton = make('button', { type: 'button', class: 'wide', id: 'b-select' }, 'Select');
    selectButton.addEventListener('pointerdown', () => choose(!selecting));
    ordersButton = make('button', { type: 'button', class: 'wide', id: 'b-orders' }, 'Orders');
    ordersButton.addEventListener('pointerdown', () => { $('orders').classList.toggle('hidden'); });
    $('squads').append(selectButton, ...squads, ordersButton);
    const lift = () => { letGo(); link.press(0); for (const b of document.querySelectorAll('.down'))
        b.classList.remove('down'); };
    window.addEventListener('blur', lift);
    document.addEventListener('visibilitychange', () => { if (document.hidden)
        lift(); });
    window.addEventListener('resize', resize);
    for (const k of ['gesturestart', 'contextmenu', 'selectstart', 'dblclick'])
        document.addEventListener(k, (e) => { if (playing)
            e.preventDefault(); });
    document.addEventListener('touchmove', (e) => { if (playing && !e.target.closest?.('#cover, #orders, #views'))
        e.preventDefault(); }, { passive: false });
}
// ====================================================================== what the host says
function hear(m, now) {
    switch (m.t) {
        case 'room': {
            const before = room?.stage;
            room = m;
            if (m.stage === 'lobby') {
                const stopped = before === 'match';
                stopPlay();
                lobby(stopped ? 'The host ended the match.' : '');
            }
            else if (!playing)
                card(make('p', {}, 'The match is starting …'));
            else if (ended)
                cover();
            break;
        }
        case 'begin':
            begin(m);
            break;
        case 'walls':
            map.addWalls(m.v);
            viewer.addWalls(m.v);
            break;
        case 's':
            if (!playing)
                break;
            time.add(m, now);
            stats.states++;
            break;
        case 'events':
            map.happen(m.v, now);
            viewer.happen(m.v, now);
            tell(m.v);
            break;
        case 'note':
            note(m.text, m.kind);
            break;
        case 'controls':
            controls(m.controls);
            break;
        case 'pause':
            paused = m.why;
            resumeAt = 0;
            cover();
            break;
        case 'resume':
            paused = '';
            resumeAt = m.in ? now + m.in * 1000 : 0;
            cover();
            break;
        case 'end':
            over = m;
            ended = true;
            link.play(false);
            cover();
            break;
        case 'refused':
            if (playing)
                note(m.text, 'warn');
            else
                lobby(m.text);
            break;
        case 'gone':
            if (m.why === 'elsewhere') {
                stopPlay();
                card(make('h2', {}, 'Open in another tab'), make('p', {}, 'You are playing in another tab or window of this browser.'), button('Play here instead', connect, 'primary'));
            }
            else
                form(GONE[m.why] ?? '');
            break;
        default: break;
    }
}
link.onMessage = hear;
link.onState = (on) => { online = on; if (playing)
    cover();
else if (room)
    lobby(); };
link.onHeld = (n, now) => { waiting.set(n, now); if (waiting.size > 200)
    waiting.delete(waiting.keys().next().value); };
let drawnHud = 0, drawn = 0;
function frame() {
    requestAnimationFrame(frame);
    if (!playing)
        return;
    const now = performance.now(), v = time.at(now);
    if (resumeAt) {
        if (now > resumeAt) {
            resumeAt = 0;
        }
        cover();
    }
    if (!v)
        return;
    if (drive.active && v.state.h[0] === drive.push)
        drive.reference = v.state.h[1]; // the host's word on what "up" is
    map.going = drive.direction(v.own.find((u) => u[1])?.[4] ?? 0);
    viewer.draw(now, Math.min(1000, now - drawn) / 1000, v);
    drawn = now;
    stats.pictures++;
    for (const [n, t] of waiting)
        if (n <= v.state.c && v.tick >= v.state.k - 1) {
            waiting.delete(n);
            stats.back.push(now - t);
            if (stats.back.length > 2000)
                stats.back.shift();
        }
    if (now - drawnHud > 60 && time.newest) {
        drawnHud = now;
        hud(time.newest);
    }
}
async function start() {
    bind();
    requestAnimationFrame(frame);
    for (let attempt = 0;; attempt++) {
        try {
            const r = await fetch('/hello', { cache: 'no-store' }), j = (await r.json());
            if (j.seated)
                connect();
            else
                form();
            return;
        }
        catch {
            card(make('p', {}, 'The host cannot be reached. Trying again …'));
            await new Promise((done) => { setTimeout(done, Math.min(4000, 500 * 2 ** attempt)); });
        }
    }
}
window.__gangupPhone = { stats, map, time, link, viewer, drive, get room() { return room; } };
void start();
//# sourceMappingURL=main.js.map
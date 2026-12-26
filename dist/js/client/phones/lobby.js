import { NEUTRALS, parseNeutral } from '../view.js';
import { load, save } from '../prefs.js';
import { MODE_NAME, TEAM_LABEL, TURN_RANGE } from './protocol.js';
export function make(tag, attributes = {}, ...content) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attributes))
        if (v !== undefined && v !== false)
            e.setAttribute(k, v === true ? '' : String(v));
    e.append(...content);
    return e;
}
const $ = (id) => { const e = document.getElementById(id); if (!e)
    throw new Error('missing #' + id); return e; };
/** The three settings of one player's phone. Only this page has them. */
export function controlSettings(link, team) {
    const c = () => ({ ...link.controls[team] });
    const pick = (label, key, options, now, set) => {
        const s = make('select', { 'data-control': key }, ...options.map(([v, text]) => make('option', { value: v, selected: v === now }, text)));
        s.addEventListener('change', () => set(s.value));
        return make('label', {}, label, s);
    };
    const turn = make('input', { type: 'range', min: TURN_RANGE.min, max: TURN_RANGE.max, step: 0.1, value: c().turn, 'data-control': 'turn' });
    turn.addEventListener('input', () => link.setControls(team, { ...c(), turn: Number(turn.value) }));
    return make('div', { class: 'controls', 'data-team': team }, pick('Stick', 'side', [['left', 'Left side'], ['right', 'Right side']], c().side, (side) => link.setControls(team, { ...c(), side })), pick('Buttons', 'size', [['s', 'Small'], ['m', 'Medium'], ['l', 'Large']], c().size, (size) => link.setControls(team, { ...c(), size })), make('label', {}, 'Turning speed', turn));
}
export function drawQr(rows, canvas) {
    const g = canvas.getContext('2d');
    if (!g)
        return;
    const n = rows ? rows.length + 8 : 1, k = Math.max(1, Math.floor(232 / n));
    canvas.width = canvas.height = n * k;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, n * k, n * k);
    g.fillStyle = '#000';
    rows?.forEach((row, y) => { for (let x = 0; x < row.length; x++)
        if (row[x] === '1')
            g.fillRect((x + 4) * k, (y + 4) * k, k, k); });
}
export class Lobby {
    link;
    form;
    describe;
    onLeave;
    view = parseNeutral(load('gangup.phones.view'));
    look = load('gangup.phones.look') === '2d' ? '2d' : '3d';
    timer = 0;
    built = '';
    /** `form` is the menu's own form: while the lobby is open it is here, so every option keeps its one place. */
    constructor(link, form, describe, onLeave) {
        this.link = link;
        this.form = form;
        this.describe = describe;
        this.onLeave = onLeave;
        $('l-form').append(form);
        const view = $('l-view'), look = $('l-look');
        view.value = this.view;
        look.value = this.look;
        view.onchange = () => { this.view = NEUTRALS.includes(view.value) ? view.value : 'all'; save('gangup.phones.view', this.view); this.tell(); };
        look.onchange = () => { this.look = look.value === '2d' ? '2d' : '3d'; save('gangup.phones.look', this.look); this.show(this.link.room); };
        form.onchange = () => this.tell();
        $('l-new').onclick = () => link.say({ t: 'code' });
        $('l-swap').onclick = () => link.say({ t: 'swap' });
        $('l-start').onclick = () => link.say({ t: 'start' });
        $('l-close').onclick = () => this.onLeave();
        $('l-address').onchange = (e) => link.say({ t: 'address', address: e.target.value });
        this.timer = window.setInterval(() => this.clock(), 500);
    }
    dispose() { clearInterval(this.timer); this.form.onchange = null; }
    /** The players are shown what the host has chosen. */
    tell() { this.link.say({ t: 'info', view: this.view, ...this.describe() }); }
    problem(text) { $('l-problem').textContent = text; }
    clock() {
        const r = this.link.room, s = Math.ceil(this.link.codeLeft);
        if (!r)
            return;
        $('l-left').textContent = r.codeDead ? 'Too many wrong codes were tried. Make a new code.' : s <= 0 ? 'This code has expired. Make a new one.' : `Valid for ${s >= 90 ? `${Math.ceil(s / 60)} minutes` : `${s} seconds`}`;
        $('l-code').classList.toggle('dead', r.codeDead || s <= 0);
    }
    show(r) {
        if (!r)
            return;
        $('l-code').textContent = r.code;
        $('l-url').textContent = r.url ? r.url.replace(/\/$/, '') : 'No network address';
        drawQr(r.qr, $('l-qr'));
        const address = $('l-address');
        address.replaceChildren(...r.addresses.map((a) => make('option', { value: a.address, selected: a.address === r.address }, `${a.address}${a.name ? ` (${a.name})` : ''}${a.virtual ? ' · virtual, usually not reachable' : a.likely ? ' · recommended' : ''}`)));
        $('l-visitors').textContent = r.visitors ? 'A device has reached this address.' : 'No other device has reached this address yet.';
        $('l-mode').textContent = r.mode ? MODE_NAME[r.mode] : r.players.some(Boolean) ? 'The first player is choosing the mode …' : 'Waiting for the first player';
        const pvp = r.mode === 'pvp';
        $('lobby').classList.toggle('pvp', pvp);
        $('lobby').classList.toggle('pvs', r.mode === 'pvs');
        $('lobby').classList.toggle('look3d', this.look === '3d');
        this.seats(r, pvp);
        const need = pvp ? r.players : r.mode ? [r.players[0]] : [null], ok = need.every((p) => p && p.online && p.ready);
        $('l-start').disabled = !ok;
        $('l-swap').disabled = !pvp || !r.players.some(Boolean);
        $('l-hint').textContent = ok ? 'Everybody is ready.' : !r.players.some(Boolean) ? 'Scan the code or type the address on a phone, then enter the 4 characters.' : !r.mode ? '' : pvp && r.players.some((p) => !p) ? 'Waiting for the second phone: same address, same code.' : 'Waiting for the players to press Ready.';
        this.clock();
    }
    seats(r, pvp) {
        const key = JSON.stringify([r.players, r.mode]);
        if (key === this.built)
            return; // do not take a slider out of the host's hand
        this.built = key;
        const rows = [0, 1].map((team) => {
            const p = r.players[team];
            const box = make('div', { class: `seat t${team}`, 'data-seat': team });
            if (!p)
                box.append(make('b', {}, TEAM_LABEL[team]), make('span', { class: 'small' }, team === 1 && !pvp ? (r.mode === 'pvs' ? 'SLAI' : r.mode === 'pvn' ? 'NPC' : 'free') : 'free'));
            else {
                const remove = make('button', { type: 'button' }, 'Remove');
                remove.addEventListener('click', () => this.link.say({ t: 'remove', team }));
                box.append(make('b', {}, `${TEAM_LABEL[team]}: `, p.name), make('span', { class: `small ${p.ready ? 'ok' : ''}` }, !p.online ? 'connection lost' : p.ready ? 'ready' : 'not ready'), remove, controlSettings(this.link, team));
            }
            return box;
        });
        $('l-seats').replaceChildren(...rows);
    }
}
//# sourceMappingURL=lobby.js.map
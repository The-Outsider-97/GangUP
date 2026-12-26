import { RULES } from './constants.js';
import { MAP_IDS } from './arena.js';
import { Match, humansOf } from './match.js';
/**
 * Reads the replays the game saves. Version 1 (one person, or none) and version 2 (two people) differ only in `config.humanTeams`. `config.rules`
 * says which rules were played by; a replay without it is played by the rules of its time.
 *
 * A replay holds what people did. A match between two people therefore plays again exactly, and so does one against the scripted opponent when the caller lets the same
 * scripted director decide again (`everyTick`). SLAI's answers are not recorded: such a match cannot be repeated from the file alone.
 */
export const REPLAY_VERSIONS = [1, 2];
const ACTIONS = ['fire', 'swipe', 'thrust', 'reload', 'switch'];
const object = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isTeam = (v) => v === 0 || v === 1;
/** Check a saved replay. Throws an Error that says what is wrong. */
export function readReplay(source) {
    const r = typeof source === 'string' ? JSON.parse(source) : source;
    if (!object(r) || !REPLAY_VERSIONS.includes(r.version))
        throw new Error('not a GangUP replay, or from a newer version');
    const c = r.config;
    if (!Number.isInteger(r.seed) || !object(c) || !(c.humanTeam === null || isTeam(c.humanTeam)))
        throw new Error('the replay has no valid settings');
    if (c.humanTeams !== undefined && !(Array.isArray(c.humanTeams) && c.humanTeams.every(isTeam)))
        throw new Error('the replay names an unknown team');
    if (c.map !== undefined && !MAP_IDS.includes(c.map))
        throw new Error('the replay is of an unknown map');
    if (c.rules !== undefined && !(Number.isInteger(c.rules) && c.rules >= 1 && c.rules <= RULES))
        throw new Error('the replay is from a newer version');
    if (!Array.isArray(r.inputs))
        throw new Error('the replay has no inputs');
    const humans = humansOf(c);
    let last = 0;
    for (const i of r.inputs) {
        if (!object(i) || !Number.isInteger(i.tick) || i.tick < last || !isTeam(i.team) || !humans.includes(i.team))
            throw new Error('the replay holds an input that no player can have given');
        last = i.tick;
        if (!(i.kind === 'act' ? ACTIONS.includes(i.data) : (i.kind === 'cmd' || i.kind === 'ctl') && object(i.data)))
            throw new Error('the replay holds an unknown input');
    }
    return r;
}
/** The match of a replay before its first tick. */
export function replayMatch(r) {
    return new Match({ seed: r.seed, humanTeam: r.config.humanTeam, humanTeams: r.config.humanTeams, episodeId: r.config.episodeId, map: r.config.map, rules: r.config.rules ?? 1 });
}
/** Play a replay to where it was saved, normally the end of the match (or up to `maxTicks`). `everyTick` runs before each tick: directors of teams that no person plays. */
export function playReplay(source, opts = {}) {
    const r = readReplay(source), m = opts.match ?? replayMatch(r);
    const end = r.events?.find((e) => e.type === 'end')?.tick ?? r.inputs[r.inputs.length - 1]?.tick ?? 0; // a replay saved before the end stops at its last input
    const max = opts.maxTicks ?? end + 1;
    let i = 0;
    while (!m.result.over && m.tick < max) {
        for (; i < r.inputs.length && r.inputs[i].tick <= m.tick; i++) {
            const { team, kind, data } = r.inputs[i];
            if (kind === 'ctl') {
                const d = data;
                m.setControls(team, d.throttle, d.turn, d.sprint === true);
            }
            else if (kind === 'act')
                m.mainAction(team, data);
            else
                m.submit({ source: 'human', team, cmd: data, issuedAt: m.tick });
        }
        opts.everyTick?.(m);
        m.step();
    }
    return m;
}
//# sourceMappingURL=replay.js.map
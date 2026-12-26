/** What a phone and the host page say to each other. Only formats: no rules, no state, and nothing about the match that a phone may not know. Shared by both pages. */
export const MODE_NAME = { pvn: 'Player v NPC', pvs: 'Player v SLAI', pvp: 'Player v Player' };
export const TEAM_LABEL = ['Green', 'Red'];
export const VIEW_TEXT = {
    all: 'Everything: the big screen shows the whole arena and all units, also yours.',
    shared: 'Shared sight: the big screen shows only what both teams see at that moment.',
};
export const DEFAULT_CONTROLS = { side: 'left', size: 'm', turn: 1 };
/** How fast the Main turns to where the stick points: a part of what the rules allow. */
export const TURN_RANGE = { min: 0.3, max: 1 };
export function parseControls(v) {
    const o = (typeof v === 'object' && v !== null ? v : {}), turn = Number(o.turn);
    return { side: o.side === 'right' ? 'right' : 'left', size: o.size === 's' || o.size === 'l' ? o.size : 'm', turn: Number.isFinite(turn) ? Math.min(TURN_RANGE.max, Math.max(TURN_RANGE.min, turn)) : 1 };
}
export const DOCTRINES = ['Defend', 'Press', 'Harass', 'Disengage'];
export const FORMATIONS = ['Compact', 'Line', 'Spread'];
export const ACTIVITIES = ['idle', 'moving', 'engaged', 'retreating'];
export const RELEASE_MS = 300; // a phone that says nothing for so long has let go of its controls
export const HEARTBEAT_MS = 100; // so it says something this often
//# sourceMappingURL=protocol.js.map
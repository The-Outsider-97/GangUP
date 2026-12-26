/** Why an order was not carried out, for a person. A unit that cannot be a target gives one answer, whether it is hidden or gone: the difference would be news about it. */
export const REASONS = {
    'hidden-target': 'Target is not currently visible',
    'bad-target': 'Target is not currently visible',
    unreachable: 'No walkable route to that point',
    'bad-destination': 'No walkable ground there',
    'squad-full': 'A squad holds at most 10 soldiers',
    'bad-member': 'Only your living soldiers can join a squad',
    'follow-cycle': 'That follow order would create a loop',
    'main-defeated': 'Your Main is defeated: no new orders',
    'empty-squad': 'That squad has no members',
    'bad-slot': 'Invalid squad number',
};
//# sourceMappingURL=reasons.js.map
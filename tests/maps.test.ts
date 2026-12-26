/** The maps: fair to both sides, playable everywhere, and part of what a match is (seed, replay), of what SLAI is told and of nothing else. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildObservation } from '../src/ai/observation.js';
import { DEFAULT_MAP, MAP_IDS, isFree, makeArena, mapName, parseMap, randomMap } from '../src/engine/arena.js';
import { MAIN, SOLDIER } from '../src/engine/constants.js';
import { segmentBlocked } from '../src/engine/geom.js';
import { Match } from '../src/engine/match.js';
import { NavGrid } from '../src/engine/pathfinding.js';
import { baselineDirectors, fingerprint, stepN } from './helpers.js';

for (const id of MAP_IDS) {
  test(`map ${id}: mirrored both ways, spawns and supply free, every free square reachable, spawns out of each other's sight`, () => {
    const a = makeArena(id);
    for (let x = 0.5; x < a.width; x++) for (let y = 0.5; y < a.height; y++) {
      const f = isFree(a, x, y, 0.4);
      assert.equal(f, isFree(a, a.width - x, y, 0.4), `left/right at ${x},${y}`);
      assert.equal(f, isFree(a, x, a.height - y, 0.4), `top/bottom at ${x},${y}`);
    }
    assert.ok(a.obstacles.every((o) => o.x0 >= 0 && o.y0 >= 0 && o.x1 <= a.width && o.y1 <= a.height && o.x0 < o.x1 && o.y0 < o.y1));
    for (const s of a.mainSpawn) assert.ok(isFree(a, s.x, s.y, MAIN.radius + 1));
    assert.ok(isFree(a, a.supply.x, a.supply.y, 3), 'supply');
    for (const z of a.zones) assert.ok(a.obstacles.every((o) => o.x1 <= z.x0 || o.x0 >= z.x1 || o.y1 <= z.y0 || o.y0 >= z.y1), 'nothing stands in a reinforcement zone');
    const [p, q] = a.mainSpawn;
    assert.ok(segmentBlocked(a.obstacles, p.x, p.y, q.x, q.y));
    for (const [cls, r] of [['large', MAIN.radius], ['small', SOLDIER.radius]] as const) {
      const nav = new NavGrid(a);
      const seen = new Set<number>([8 + 30 * nav.w]);
      const todo = [[8, 30]];
      while (todo.length) {
        const [cx, cy] = todo.pop()!;
        for (const [nx, ny] of [[cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]]) {
          if (nav.isBlocked(cls, nx, ny) || seen.has(nx + ny * nav.w)) continue;
          seen.add(nx + ny * nav.w);
          todo.push([nx, ny]);
        }
      }
      let free = 0;
      for (let x = 0; x < nav.w; x++) for (let y = 0; y < nav.h; y++) if (!nav.isBlocked(cls, x, y)) free++;
      assert.equal(seen.size, free, `${cls} (radius ${r}): no pocket is closed off`);
    }
  });
}

test('maps differ, the default is the original one, and an unknown name falls back to it', () => {
  assert.equal(DEFAULT_MAP, 'crossroads');
  assert.equal(makeArena().obstacles.length, 14);
  assert.equal(new Set(MAP_IDS.map((id) => JSON.stringify(makeArena(id).obstacles))).size, MAP_IDS.length);
  assert.equal(new Set(MAP_IDS.map(mapName)).size, MAP_IDS.length);
  assert.equal(parseMap('../etc'), DEFAULT_MAP);
  assert.equal(parseMap('ruins'), 'ruins');
});

test('random picks by the seed, and every map comes up', () => {
  const count = new Map<string, number>();
  for (let s = 0; s < 6000; s++) { assert.equal(randomMap(s), randomMap(s)); count.set(randomMap(s), (count.get(randomMap(s)) ?? 0) + 1); }
  for (const id of MAP_IDS) assert.ok((count.get(id) ?? 0) > 600, `${id}: ${count.get(id)}`);
});

test('the same seed and map repeat the match, another map is another match, and sharing path fields between maps changes nothing', () => {
  const play = (id: (typeof MAP_IDS)[number]): string => {
    const m = new Match({ seed: 9, humanTeam: null, map: id });
    stepN(m, 60 * 25, baselineDirectors(m));
    assert.equal(m.replay.config.map, id);
    return fingerprint(m);
  };
  const plain = MAP_IDS.map(play);
  assert.deepEqual(MAP_IDS.map(play), plain);
  assert.equal(new Set(plain).size, MAP_IDS.length);
  NavGrid.shareFields(3000);
  try { assert.deepEqual(MAP_IDS.map(play), plain); } finally { NavGrid.shareFields(0); }
});

test('SLAI is told the map it plays on', () => {
  for (const id of MAP_IDS) {
    const m = new Match({ seed: 1, humanTeam: null, map: id });
    m.step();
    assert.deepEqual(buildObservation(m, 1, 'hard', 400).terrain.obstacles, makeArena(id).obstacles);
  }
});

/** Which thresholds of `FETCH` (src/ai/scripted.ts) make the scripted player fetch the crate at the right time? Every seed is played from both sides on every map in turn; the matches of
 *  one seed are one observation. The other side fetches it only for ammunition, as before rules version 3.
 *    tsx src/tools/crate-experiment.ts [seeds] [first seed] ['{"health":0.7,"soldiers":15}' ...] */
import { AIDirector } from '../ai/director.js';
import { FETCH } from '../ai/scripted.js';
import { MAP_IDS } from '../engine/arena.js';
import { Match } from '../engine/match.js';
import { NavGrid } from '../engine/pathfinding.js';
import type { Team } from '../engine/types.js';

const [seeds = '24', first = '61000', ...given] = process.argv.slice(2), old = { health: 0, soldiers: 0 };
NavGrid.shareFields(3000);
for (const text of given.length ? given : [JSON.stringify(FETCH)]) {
  const wanted = JSON.parse(text) as typeof FETCH, per: number[] = [];
  let open = 0, crates = [0, 0], seconds = 0;
  for (let i = 0; i < Number(seeds); i++) {
    let sum = 0;
    for (const mine of [0, 1] as Team[]) {
      const m = new Match({ seed: Number(first) + i, humanTeam: null, map: MAP_IDS[i % MAP_IDS.length] });
      const ds = ([0, 1] as Team[]).map((t) => { const d = new AIDirector(t, { difficulty: 'hard', mode: 'baseline', baseUrl: '', deadlineMs: 400 }); d.attach(m); return d; });
      m.listeners.push((e) => { if (e.type === 'pickupTaken') crates[e.team === mine ? 0 : 1]++; });
      while (!m.result.over && m.tick < 60 * 600) { for (const d of ds) { Object.assign(FETCH, d.team === mine ? wanted : old); d.poll(m); } m.step(); }
      if (!m.result.over) open++;
      seconds += m.tick / 60;
      sum += m.result.winner === null ? 0.5 : m.result.winner === mine ? 1 : 0;
    }
    per.push(sum / 2);
  }
  const n = per.length, mean = per.reduce((a, b) => a + b, 0) / n, se = Math.sqrt(per.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1) / n);
  console.log(text, `score ${mean.toFixed(3)} (95 %: ${(mean - 1.96 * se).toFixed(3)} to ${(mean + 1.96 * se).toFixed(3)})`, `${2 * n} matches, ${open} undecided, crates ${crates.join(' v ')}, average ${Math.round(seconds / 2 / n)} s`);
}

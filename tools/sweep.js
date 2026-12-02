'use strict';
/* Settings sweep: try every combination of settings for one bot level
 * against the unchanged level, best first.
 *
 *   node tools/sweep.js <level> '<grid JSON>' [games] [seed] [--jobs N] [--vs <level>]
 *
 * grid: {"SEARCH_OPTS": {"depth": [4, 8, 12], "rollouts": [8, 16]}} -> 6 combos.
 * Objects: SEARCH_OPTS, EXPERT_OPTS, MEDIUM_OPTS, HUNTER_OPTS (src/bots.js and
 * src/search.js list the settings). Each combo is a duel: one seat of <level>
 * with the combo's settings against three seats of --vs (default the same
 * level with its normal settings). Equal = 25%; the 95% range says whether a
 * combo is really better. Same seeds for every combo, so they compare fairly.
 * Tune on one seed range, then confirm the winner on fresh seeds with duel.js.
 */
const { spawnSync } = require('child_process');
const path = require('path');

let args = process.argv.slice(2);
function flag(name, def) {
  const i = args.indexOf(name);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
}
const jobs = flag('--jobs', '16');
const vsArg = flag('--vs', null);
const [level, gridArg, gamesArg, seedArg] = args;
if (!level || !gridArg) {
  console.error("Usage: node tools/sweep.js <level> '<grid JSON>' [games] [seed] [--jobs N] [--vs <level>]");
  process.exit(1);
}
const vs = vsArg || level;
const grid = JSON.parse(gridArg);
const games = Number(gamesArg) || 200;
const seed = seedArg === undefined ? 1 : Number(seedArg);

// every combination: [{OBJ: {key: value}}, ...]
let combos = [{}];
for (const obj of Object.keys(grid)) {
  for (const key of Object.keys(grid[obj])) {
    const next = [];
    for (const c of combos) {
      for (const v of grid[obj][key]) {
        const d = JSON.parse(JSON.stringify(c));
        (d[obj] = d[obj] || {})[key] = v;
        next.push(d);
      }
    }
    combos = next;
  }
}

function wilson(k, n) {
  const z = 1.96, p = k / n, den = 1 + z * z / n;
  const mid = (p + z * z / (2 * n)) / den;
  const half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}
const pct = (v) => (100 * v).toFixed(1) + '%';
const label = (c) => Object.keys(c).map((o) => Object.keys(c[o]).map((k) => k + '=' + c[o][k]).join(' ')).join(' ');

console.log('Sweep: 1 ' + level + ' (combo) vs 3 ' + vs + ', ' + combos.length + ' combos x ' + games +
  ' games, seeds ' + seed + '..' + (seed + games - 1));
const t0 = Date.now();
const rows = [];
for (const c of combos) {
  const env = Object.assign({}, process.env, { A_OPTS: JSON.stringify(c) });
  const r = spawnSync(process.execPath, [path.join(__dirname, 'bench.js'), '--solo', level, vs,
    String(games), String(seed), '--jobs', jobs], { encoding: 'utf8', env: env });
  if (r.status !== 0) { process.stderr.write(r.stderr || ''); process.exit(1); }
  const wins = Number(/: (\d+) wins/.exec(r.stdout)[1]);
  const u = /unfinished: (\d+)/.exec(r.stdout);
  const n = games - (u ? Number(u[1]) : 0);
  const [lo, hi] = wilson(wins, n);
  rows.push({ c: c, rate: wins / n, lo: lo, hi: hi, n: n });
  console.log('  ' + label(c) + ': ' + pct(wins / n) + ' (' + pct(lo) + '-' + pct(hi) + ')');
}
rows.sort((a, b) => b.rate - a.rate);
console.log('\nBest first (equal = 25%; BETTER = whole range above 25%):');
for (const r of rows) {
  const v = r.lo > 0.25 ? 'BETTER' : r.hi < 0.25 ? 'WORSE' : '';
  console.log('  ' + (pct(r.rate) + '      ').slice(0, 7) + ' ' + (('(' + pct(r.lo) + '-' + pct(r.hi) + ')') + '              ').slice(0, 16) +
    (v + '          ').slice(0, 8) + label(r.c));
}
console.log(((Date.now() - t0) / 1000).toFixed(0) + ' s');

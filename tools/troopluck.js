'use strict';
/* How much do starting troops decide the game? Plays the same maps under
 * different starts and compares who wins.
 *
 *   node tools/troopluck.js [level] [games] [--map wilds] [--seed N] [--jobs N]
 *
 * Variants (same map seeds for all of them):
 *   as dealt      the normal random start
 *   even troops   same realms, but every realm starts with 3 troops (the
 *                 average roll), so only territory luck is left
 *   even count    same troops per realm, but realms re-dealt so every nation
 *                 holds the same number (+-1), so mostly troop luck is left
 *   even both     even count and 3 troops everywhere
 * For each it prints the spread of starting troop totals and how often the
 * nation with the most starting troops wins (25% would mean troops do not
 * matter at all).
 * Then "extra troops": one nation (rotating) gets +5, +10 or +20 troops spread
 * over its realms, against the same game left alone; the change in its win
 * rate is what those troops are worth.
 */
const Game = require('../src/game.js');
require('../src/bots.js');
require('../src/search.js');

let args = process.argv.slice(2);
function flag(name, def) {
  const i = args.indexOf(name);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
}
const mapKind = flag('--map', null);
const seed0 = Number(flag('--seed', 50001));
const jobs = Math.max(1, Number(flag('--jobs', 1)));
const level = args[0] || 'hard';
const games = Number(args[1]) || 1000;
const MapGen = mapKind === 'wilds' ? require('../src/mapgen.js') : null;
const MAX_TURNS = 3000;
const BONUS = [5, 10, 20];

function fresh(i) {
  const s = seed0 + i;
  return Game.createGame({ seed: s, auto: true, levels: [level, level, level, level],
    map: MapGen ? MapGen.generate(s) : undefined });
}

// Re-deal the non-space realms so each nation holds the same count (+-1),
// keeping each realm's troops. Uses its own random stream.
function evenCount(g, s) {
  const rand = Game.mulberry32((s ^ 0x7f4a7c15) >>> 0);
  const tiles = g.map.tiles.filter((t) => g.owner[t] >= 0);
  for (let i = tiles.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const x = tiles[i]; tiles[i] = tiles[j]; tiles[j] = x;
  }
  g.states = [[], [], [], []];
  const start = Math.floor(rand() * 4);
  tiles.forEach((t, k) => { const n = (start + k) % 4; g.owner[t] = n; });
  for (const t of g.map.tiles) if (g.owner[t] >= 0) g.states[g.owner[t]].push(t);   // board order
}
function evenTroops(g) { for (const t of g.map.tiles) if (g.owner[t] >= 0) g.troops[t] = 3; }

function troopsOf(g) { return [0, 1, 2, 3].map((n) => Game.totalTroops(g, n)); }

function playVariant(i, kind) {
  const g = fresh(i);
  if (kind === 'count' || kind === 'both') evenCount(g, seed0 + i);
  if (kind === 'troops' || kind === 'both') evenTroops(g);
  const T = troopsOf(g);
  const top = T.indexOf(Math.max.apply(null, T));
  const tie = T.filter((v) => v === T[top]).length > 1;
  const counts = g.states.map((x) => x.length);
  const gap = Math.max.apply(null, counts) - Math.min.apply(null, counts);
  const w = Game.playToEnd(g, MAX_TURNS);
  return { w: w, top: tie ? -1 : top, spread: Math.max.apply(null, T) - Math.min.apply(null, T), gap: gap };
}

function playBonus(i, extra) {
  const seat = i % 4;
  const g = fresh(i);
  if (extra > 0) {
    const list = g.states[seat];
    for (let k = 0; k < extra; k++) g.troops[list[k % list.length]]++;
  }
  return Game.playToEnd(g, MAX_TURNS) === seat ? 1 : 0;
}

function work(lo, hi) {
  const out = { as: [], troops: [], count: [], both: [], bonus: {} };
  for (const b of [0].concat(BONUS)) out.bonus[b] = 0;
  for (let i = lo; i < hi; i++) {
    out.as.push(playVariant(i, 'as'));
    out.troops.push(playVariant(i, 'troops'));
    out.count.push(playVariant(i, 'count'));
    out.both.push(playVariant(i, 'both'));
    for (const b of [0].concat(BONUS)) out.bonus[b] += playBonus(i, b);
  }
  return out;
}

if (process.env.TROOP_CHILD) {
  const [lo, hi] = process.env.TROOP_CHILD.split(',').map(Number);
  process.stdout.write('RESULT ' + JSON.stringify(work(lo, hi)) + '\n');
  process.exit(0);
}

const pct = (v) => (100 * v).toFixed(1) + '%';
function med(a) { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; }
function report(r, secs) {
  console.log('Starting troops, ' + level + ' x4' + (mapKind ? ' on ' + mapKind + ' maps' : ' on the classic board') +
    ', ' + games + ' maps (seeds ' + seed0 + '..' + (seed0 + games - 1) + ')');
  console.log('');
  console.log('variant        troop gap   realm gap   most troops wins');
  for (const [k, name] of [['as', 'as dealt'], ['troops', 'even troops'], ['count', 'even count'], ['both', 'even both']]) {
    const rows = r[k];
    const fin = rows.filter((x) => x.w >= 0 && x.top >= 0);
    const won = fin.filter((x) => x.w === x.top).length;
    console.log('  ' + (name + '             ').slice(0, 13) +
      ('median ' + med(rows.map((x) => x.spread)) + '        ').slice(0, 12) +
      ('median ' + med(rows.map((x) => x.gap)) + '        ').slice(0, 12) +
      (fin.length ? pct(won / fin.length) + ' of ' + fin.length : '-'));
  }
  console.log('  (gaps: most minus fewest at the start; ties for most troops are left out; 25% = no edge)');
  console.log('');
  const base = r.bonus[0] / games;
  console.log('Extra starting troops for one nation (same games without them: ' + pct(base) + ' wins):');
  for (const b of BONUS) {
    const v = r.bonus[b] / games;
    console.log('  +' + b + ' troops: ' + pct(v) + '  (' + (v >= base ? '+' : '') + (100 * (v - base)).toFixed(1) + ' points)');
  }
  console.log(secs.toFixed(1) + ' s');
}

const t0 = Date.now();
if (jobs <= 1) report(work(0, games), (Date.now() - t0) / 1000);
else {
  const { spawn } = require('child_process');
  const parts = [];
  let pending = 0;
  const per = Math.ceil(games / jobs);
  for (let j = 0; j < jobs; j++) {
    const lo = j * per, hi = Math.min(games, lo + per);
    if (lo >= hi) continue;
    pending++;
    const child = spawn(process.execPath, [__filename].concat(process.argv.slice(2)), {
      env: Object.assign({}, process.env, { TROOP_CHILD: lo + ',' + hi }), stdio: ['ignore', 'pipe', 'inherit'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', () => {
      const m = /RESULT (.*)/.exec(out);
      if (!m) { console.error('worker failed'); process.exit(1); }
      parts.push(JSON.parse(m[1]));
      if (--pending === 0) {
        const all = { as: [], troops: [], count: [], both: [], bonus: {} };
        for (const p of parts) {
          for (const k of ['as', 'troops', 'count', 'both']) all[k] = all[k].concat(p[k]);
          for (const b of Object.keys(p.bonus)) all.bonus[b] = (all.bonus[b] || 0) + p.bonus[b];
        }
        report(all, (Date.now() - t0) / 1000);
      }
    });
  }
}

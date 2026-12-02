'use strict';
/* Starting odds: how much does a good start decide the game?
 *
 *   node tools/startodds.js map <seed> [level] [plays] [--jobs N]
 *     One map (the ?seed=N map in the browser). Plays it <plays> times with
 *     different dice, all four seats at <level>, and prints each nation's
 *     start (territories, troops, income, strength share) and how often it won.
 *
 *   node tools/startodds.js survey [level] [maps] [seed] [--jobs N]
 *     Many maps, one game each. Win rate by start rank (strongest start to
 *     weakest), by strength share, and by seat (red moves first), plus a
 *     one-number formula: P(win) = exp(b x share) / sum over nations, fitted
 *     on the first half of the maps and checked on the second half.
 *
 * Strength = troops + 3 x income per turn (the bots' own measure); a nation's
 * share is its strength over the total. Equal starts would be 25% each.
 * Levels: any bench level; default hard (fast). expert is the real Expert
 * (plan search, about 1 s per game per process).
 */
const Game = require('../src/game.js');
require('../src/bots.js');
require('../src/search.js');

const MAX_TURNS = 3000;
let args = process.argv.slice(2);
let jobs = 1;
const ji = args.indexOf('--jobs');
if (ji >= 0) { jobs = Math.max(1, Number(args[ji + 1]) || 1); args.splice(ji, 2); }
const mode = args[0];

function start(g) {
  const out = [];
  let total = 0;
  for (let n = 0; n < 4; n++) {
    const troops = Game.totalTroops(g, n), income = Game.calculateReinforcements(g, n);
    const s = troops + 3 * income;
    total += s;
    out.push({ tiles: g.states[n].length, troops: troops, income: income, strength: s });
  }
  for (const o of out) o.share = o.strength / total;
  const order = [0, 1, 2, 3].sort((a, b) => out[b].strength - out[a].strength || a - b);
  order.forEach((n, r) => { out[n].rank = r + 1; });
  return out;
}

// Games [lo, hi) of a job; each returns { winner, start } (winner -1 = unfinished).
function play(job, lo, hi) {
  const res = [];
  for (let i = lo; i < hi; i++) {
    let g;
    if (job.mode === 'map') {
      const base = Game.createGame({ seed: job.seed, auto: true, levels: job.levels });
      g = Game.cloneGame(base, (job.seed * 7919 + i * 104729 + 1) >>> 0);   // same map, new dice
    } else {
      g = Game.createGame({ seed: job.seed + i, auto: true, levels: job.levels });
    }
    const st = start(g);
    const w = Game.playToEnd(g, MAX_TURNS);
    res.push({ winner: w, start: st });
  }
  return res;
}

function runAll(job, count, done) {
  if (jobs <= 1) { done(play(job, 0, count)); return; }
  const { spawn } = require('child_process');
  const parts = [];
  let pending = 0;
  const per = Math.ceil(count / jobs);
  for (let j = 0; j < jobs; j++) {
    const lo = j * per, hi = Math.min(count, lo + per);
    if (lo >= hi) continue;
    pending++;
    const child = spawn(process.execPath, [__filename], {
      env: Object.assign({}, process.env, { STARTODDS_CHILD: JSON.stringify({ job: job, lo: lo, hi: hi }) }),
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', () => {
      const m = /RESULT (.*)/.exec(out);
      if (!m) { console.error('worker failed'); process.exit(1); }
      parts[j] = JSON.parse(m[1]);
      if (--pending === 0) done([].concat.apply([], parts.filter(Boolean)));
    });
  }
}

if (process.env.STARTODDS_CHILD) {
  const c = JSON.parse(process.env.STARTODDS_CHILD);
  process.stdout.write('RESULT ' + JSON.stringify(play(c.job, c.lo, c.hi)) + '\n');
  process.exit(0);
}

const pct = (v) => (100 * v).toFixed(1) + '%';
function range(k, n) {      // Wilson 95%
  if (!n) return '';
  const z = 1.96, p = k / n, den = 1 + z * z / n;
  const mid = (p + z * z / (2 * n)) / den;
  const half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den;
  return pct(Math.max(0, mid - half)) + '-' + pct(Math.min(1, mid + half));
}
const pad = (s, n) => (String(s) + ' '.repeat(n)).slice(0, n);

// P(nation i wins) = exp(b * share_i) / sum_j exp(b * share_j)
function probs(b, shares) {
  const e = shares.map((s) => Math.exp(b * s));
  const t = e.reduce((a, v) => a + v, 0);
  return e.map((v) => v / t);
}
function fitB(games) {
  let b = 0;
  for (let it = 0; it < 4000; it++) {
    let grad = 0;
    for (const g of games) {
      const sh = g.start.map((o) => o.share);
      const p = probs(b, sh);
      let mean = 0;
      for (let i = 0; i < 4; i++) mean += p[i] * sh[i];
      grad += sh[g.winner] - mean;
    }
    b += 20 * grad / games.length;
  }
  return b;
}

const t0 = Date.now();
if (mode === 'map') {
  const seed = Number(args[1]);
  const level = args[2] || 'hard';
  const plays = Number(args[3]) || 400;
  if (!(seed >= 0)) { console.error('Usage: node tools/startodds.js map <seed> [level] [plays] [--jobs N]'); process.exit(1); }
  const job = { mode: 'map', seed: seed, levels: [level, level, level, level] };
  runAll(job, plays, (res) => {
    const st = res[0].start;
    const fin = res.filter((r) => r.winner >= 0);
    console.log('Map seed ' + seed + ', ' + level + ' x4, ' + plays + ' plays with different dice' +
      (plays - fin.length ? ' (' + (plays - fin.length) + ' unfinished)' : ''));
    console.log('nation  tiles troops income strength  share  start rank   won   (95% range)');
    for (let n = 0; n < 4; n++) {
      const o = st[n];
      const k = fin.filter((r) => r.winner === n).length;
      console.log(pad(Game.NAMES[n], 8) + pad(o.tiles, 6) + pad(o.troops, 7) + pad('+' + o.income, 7) +
        pad(o.strength, 10) + pad(pct(o.share), 7) + pad(o.rank, 12) + pad(pct(k / fin.length), 7) +
        '(' + range(k, fin.length) + ')');
    }
    console.log(((Date.now() - t0) / 1000).toFixed(1) + ' s');
  });
} else if (mode === 'survey') {
  const level = args[1] || 'hard';
  const maps = Number(args[2]) || 2000;
  const seed = args[3] === undefined ? 30001 : Number(args[3]);
  const job = { mode: 'survey', seed: seed, levels: [level, level, level, level] };
  runAll(job, maps, (res) => {
    const fin = res.filter((r) => r.winner >= 0);
    console.log('Survey: ' + level + ' x4, ' + maps + ' maps (seeds ' + seed + '..' + (seed + maps - 1) + '), one game each' +
      (maps - fin.length ? ', ' + (maps - fin.length) + ' unfinished' : ''));
    console.log('Equal starts would give 25% in every row.');
    console.log('');
    console.log('By start rank (1 = strongest start):');
    for (let r = 1; r <= 4; r++) {
      const k = fin.filter((g) => g.start[g.winner].rank === r).length;
      const sh = fin.reduce((a, g) => a + g.start.find((o) => o.rank === r).share, 0) / fin.length;
      console.log('  rank ' + r + ' (avg share ' + pct(sh) + '): wins ' + pad(pct(k / fin.length), 7) + '(' + range(k, fin.length) + ')');
    }
    console.log('');
    console.log('By start strength share:');
    const buckets = [[0, 0.2], [0.2, 0.225], [0.225, 0.25], [0.25, 0.275], [0.275, 0.3], [0.3, 0.35], [0.35, 1]];
    for (const [lo, hi] of buckets) {
      let n = 0, k = 0;
      for (const g of fin) g.start.forEach((o, i) => { if (o.share >= lo && o.share < hi) { n++; if (g.winner === i) k++; } });
      if (n) console.log('  ' + pad(pct(lo) + '-' + (hi < 1 ? pct(hi) : 'up'), 14) + pad(n + ' nations', 14) + 'win ' + pad(pct(k / n), 7) + '(' + range(k, n) + ')');
    }
    console.log('');
    console.log('By seat (red moves first):');
    for (let n = 0; n < 4; n++) {
      const k = fin.filter((g) => g.winner === n).length;
      console.log('  ' + pad(Game.NAMES[n], 8) + 'wins ' + pad(pct(k / fin.length), 7) + '(' + range(k, fin.length) + ')');
    }
    const half = Math.floor(fin.length / 2);
    const b = fitB(fin.slice(0, half));
    const test = fin.slice(half);
    let hit = 0, ll = 0;
    for (const g of test) {
      const p = probs(b, g.start.map((o) => o.share));
      if (p.indexOf(Math.max.apply(null, p)) === g.winner) hit++;
      ll -= Math.log(p[g.winner]);
    }
    console.log('');
    console.log('Starting win % formula: P(win) = exp(' + b.toFixed(1) + ' x share) / sum over the four nations');
    console.log('  checked on ' + test.length + ' held-out maps: picks the winner ' + pct(hit / test.length) +
      ' (chance 25%), log loss ' + (ll / test.length).toFixed(3) + ' (chance 1.386)');
    const ex = [0.15, 0.2, 0.25, 0.3, 0.35, 0.4].map((s) => {
      const rest = (1 - s) / 3;
      return pct(s) + ' -> ' + pct(probs(b, [s, rest, rest, rest])[0]);
    });
    console.log('  share vs win % (other three equal): ' + ex.join(', '));
    console.log(((Date.now() - t0) / 1000).toFixed(1) + ' s');
  });
} else {
  console.error('Usage:\n  node tools/startodds.js map <seed> [level] [plays] [--jobs N]\n  node tools/startodds.js survey [level] [maps] [seed] [--jobs N]');
  process.exit(1);
}

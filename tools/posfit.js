'use strict';
/* Position-value formula, P-5 step 1: record bot games, then fit a
 * conditional logistic model ("which of the nations still in wins?") on each
 * nation's share of troops, income and continent bonus at a fixed turn.
 *
 *   node tools/posfit.js [games] [--levels hard,expert2,medium] [--csv file]
 *
 * For each level, plays <games> training games (seeds 10001..) and the same
 * number of test games (seeds 20001..), all four seats at that level, and
 * takes a snapshot after 5 and 10 turns (one turn = one nation's turn, the
 * bench's unit) and after 5 and 10 rounds (each nation once = up to 4 turns).
 * Fits P(nation i wins) = exp(w.x_i) / sum_j exp(w.x_j) by gradient descent
 * on the training games and reports, on the test games: how often the top
 * pick wins, the log loss, and the same for "most troops" and chance.
 * Not wired into the search.
 */
const fs = require('fs');
const Game = require('../src/game.js');
require('../src/bots.js');

let args = process.argv.slice(2);
function flag(name, def) {
  const i = args.indexOf(name);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
}
const levels = flag('--levels', 'hard,expert2,medium').split(',');
const csvPath = flag('--csv', null);
const games = Number(args[0]) || 1000;
const MAX_TURNS = 3000;
const FEATURES = ['troops', 'income', 'continent'];

// Snapshot points: label and the turnCount at which to take it.
const POINTS = [['5 turns', () => 5], ['10 turns', () => 10],
  ['5 rounds', () => 20], ['10 rounds', () => 40]];

function snapshot(g) {
  const alive = [0, 1, 2, 3].filter((n) => g.states[n].length > 0);
  const troops = alive.map((n) => Game.totalTroops(g, n));
  const income = alive.map((n) => Game.calculateReinforcements(g, n));
  const cont = alive.map((n) => Game.ownedContinents(g, n).reduce((s, c) => s + c.bonus, 0));
  const share = (arr) => {
    const s = arr.reduce((a, b) => a + b, 0);
    return arr.map((v) => (s ? v / s : 0));
  };
  const ts = share(troops), is = share(income), cs = share(cont);
  return alive.map((n, k) => ({ nation: n, x: [ts[k], is[k], cs[k]] }));
}

// Plays one game and returns { winner, snaps: [snapshot per point or null] }.
function record(level, seed) {
  const g = Game.createGame({ seed: seed, auto: true, levels: [level, level, level, level] });
  const snaps = POINTS.map(() => null);
  while (!g.over && g.turnCount < MAX_TURNS) {
    POINTS.forEach(([, at], i) => { if (!snaps[i] && g.turnCount === at()) snaps[i] = snapshot(g); });
    Game.stepTurn(g);
  }
  return { winner: g.over ? g.result.winner : -1, turns: g.turnCount, snaps: snaps };
}

// One sample = the nations still in at the snapshot, and which one won.
function samples(recs, p) {
  const out = [];
  for (const r of recs) {
    const s = r.snaps[p];
    if (!s || r.winner < 0) continue;
    const y = s.findIndex((e) => e.nation === r.winner);
    if (y < 0) continue;
    out.push({ xs: s.map((e) => e.x), y: y });
  }
  return out;
}

function probs(w, xs) {
  const z = xs.map((x) => x.reduce((a, v, k) => a + v * w[k], 0));
  const m = Math.max.apply(null, z);
  const e = z.map((v) => Math.exp(v - m));
  const s = e.reduce((a, b) => a + b, 0);
  return e.map((v) => v / s);
}

// Conditional logit by plain gradient descent (L2 0.001); shares are 0..1.
function fit(data) {
  const w = FEATURES.map(() => 0);
  const lr = 2.0, l2 = 0.001;
  for (let it = 0; it < 3000; it++) {
    const grad = w.map(() => 0);
    for (const d of data) {
      const p = probs(w, d.xs);
      for (let i = 0; i < d.xs.length; i++) {
        const coef = (i === d.y ? 1 : 0) - p[i];
        for (let k = 0; k < w.length; k++) grad[k] += coef * d.xs[i][k];
      }
    }
    for (let k = 0; k < w.length; k++) w[k] += lr * (grad[k] / data.length - l2 * w[k]);
  }
  return w;
}

function evaluate(w, data) {
  let hit = 0, ll = 0, hitTroops = 0, llChance = 0;
  for (const d of data) {
    const p = probs(w, d.xs);
    let best = 0, bestT = 0;
    for (let i = 1; i < p.length; i++) {
      if (p[i] > p[best]) best = i;
      if (d.xs[i][0] > d.xs[bestT][0]) bestT = i;
    }
    if (best === d.y) hit++;
    if (bestT === d.y) hitTroops++;
    ll -= Math.log(Math.max(1e-12, p[d.y]));
    llChance -= Math.log(1 / d.xs.length);
  }
  const n = data.length;
  return { n: n, acc: hit / n, ll: ll / n, accTroops: hitTroops / n, llChance: llChance / n };
}

const pct = (v) => (100 * v).toFixed(1) + '%';
const csv = csvPath ? ['level,set,seed,winner,point,nation,troops,income,continent'] : null;
const t0 = Date.now();
for (const level of levels) {
  const train = [], test = [];
  for (let i = 0; i < games; i++) train.push(record(level, 10001 + i));
  for (let i = 0; i < games; i++) test.push(record(level, 20001 + i));
  if (csv) {
    for (const [set, recs, base] of [['train', train, 10001], ['test', test, 20001]]) {
      recs.forEach((r, i) => r.snaps.forEach((s, p) => s && s.forEach((e) =>
        csv.push([level, set, base + i, r.winner, POINTS[p][0].replace(' ', ''), e.nation]
          .concat(e.x.map((v) => v.toFixed(4))).join(',')))));
    }
  }
  const unf = train.concat(test).filter((r) => r.winner < 0).length;
  const avg = train.concat(test).reduce((a, r) => a + r.turns, 0) / (2 * games);
  console.log('== ' + level + ' x4: ' + games + ' train (seeds 10001..) + ' + games +
    ' test (seeds 20001..), avg ' + avg.toFixed(0) + ' turns, unfinished ' + unf);
  POINTS.forEach(([label], p) => {
    const tr = samples(train, p), te = samples(test, p);
    if (tr.length < 20 || te.length < 20) { console.log('  ' + label + ': too few games still going'); return; }
    const w = fit(tr);
    const r = evaluate(w, te);
    console.log('  ' + (label + '        ').slice(0, 9) + ' n=' + r.n +
      '  formula picks winner ' + pct(r.acc) + ' (most troops ' + pct(r.accTroops) + ')' +
      '  log loss ' + r.ll.toFixed(3) + ' (chance ' + r.llChance.toFixed(3) + ')' +
      '  w = ' + FEATURES.map((f, k) => f + ' ' + w[k].toFixed(2)).join(', '));
  });
}
if (csv) fs.writeFileSync(csvPath, csv.join('\n') + '\n');
console.log(((Date.now() - t0) / 1000).toFixed(1) + ' s');

'use strict';
/* Bot vs bot benchmark, no browser needed.
 *
 *   node tools/bench.js <levelA> <levelB> <games> [seed] [--jobs N]
 *
 * Levels: easy, medium, hard, expert. Seats rotate every game: on even games
 * levelA holds red+orange and levelB holds blue+green, on odd games they swap.
 * Game i uses map seed (seed + i), so a run is reproducible.
 *
 *   node tools/bench.js --solo <level> <others> <games> [seed] [--jobs N]
 *
 * Solo mode: one seat plays <level>, the other three play <others>. The solo
 * seat rotates (game i -> seat i % 4). Also accepts the bench-only levels
 * "sweeper", "hunter", "expert1" (first Expert), "expert2" (the one-pass
 * Expert before the search), "search" (the plan search) and "leader" (the plan
 * search that also counts the strongest rival's share against itself,
 * SEARCH_OPTS.wLeader).
 * --map wilds plays each game on the Wilds map generated from its seed.
 * --jobs N splits the games over N worker processes; the result is the same
 * as a single process for the same seed.
 * Env MEDIUM_OPTS, EXPERT_OPTS, HUNTER_OPTS, SEARCH_OPTS (JSON) override the switches
 * for every seat. Env A_OPTS (JSON, e.g. {"SEARCH_OPTS":{"depth":12}}) applies only
 * during the turns of levelA's seats, so a duel can test one side's settings.
 */
const Game = require('../src/game.js');
const Bots = require('../src/bots.js');
const Search = require('../src/search.js');
if (process.env.EXPERT_OPTS) Object.assign(Bots.EXPERT_OPTS, JSON.parse(process.env.EXPERT_OPTS));
if (process.env.MEDIUM_OPTS) Object.assign(Bots.MEDIUM_OPTS, JSON.parse(process.env.MEDIUM_OPTS));
if (process.env.HUNTER_OPTS) Object.assign(Bots.HUNTER_OPTS, JSON.parse(process.env.HUNTER_OPTS));
if (process.env.SEARCH_OPTS) Object.assign(Search.SEARCH_OPTS, JSON.parse(process.env.SEARCH_OPTS));
const LEVELS = ['easy', 'medium', 'hard', 'expert'];
const BENCH_LEVELS = LEVELS.concat('expert1', 'expert2', 'search', 'leader', 'sweeper', 'hunter');
const MAX_TURNS = 3000;

// A_OPTS: settings swapped in for levelA's seats only, restored after each turn.
const OPT_OBJECTS = { MEDIUM_OPTS: Bots.MEDIUM_OPTS, EXPERT_OPTS: Bots.EXPERT_OPTS,
  HUNTER_OPTS: Bots.HUNTER_OPTS, SEARCH_OPTS: Search.SEARCH_OPTS };
let aSeats = [];
if (process.env.A_OPTS) {
  const over = JSON.parse(process.env.A_OPTS);
  for (const k of Object.keys(over)) if (!OPT_OBJECTS[k]) throw new Error('A_OPTS: unknown ' + k);
  Game.setBotRunner(function (g, n) {
    if (!aSeats.includes(n)) { Bots.botTurn(g, n); return; }
    const saved = {};
    for (const k of Object.keys(over)) {
      saved[k] = Object.assign({}, OPT_OBJECTS[k]);
      Object.assign(OPT_OBJECTS[k], over[k]);
    }
    try { Bots.botTurn(g, n); } finally {
      for (const k of Object.keys(saved)) Object.assign(OPT_OBJECTS[k], saved[k]);
    }
  });
}

let args = process.argv.slice(2);
let jobs = 1;
const ji = args.indexOf('--jobs');
if (ji >= 0) { jobs = Math.max(1, Number(args[ji + 1]) || 1); args.splice(ji, 2); }
let mapKind = null;
const mi = args.indexOf('--map');
if (mi >= 0) { mapKind = args[mi + 1]; args.splice(mi, 2); }
// --map wilds or wilds:<realms> (e.g. wilds:30 small, wilds:62 large)
const mapRealms = mapKind && mapKind.indexOf(':') > 0 ? Number(mapKind.split(':')[1]) : undefined;
if (mapKind && mapKind.split(':')[0] !== 'wilds') { console.error('--map: only "wilds" or "wilds:<realms>"'); process.exit(1); }
const MapGen = mapKind ? require('../src/mapgen.js') : null;
const solo = args[0] === '--solo';
if (solo) args = args.slice(1);
const [levelA, levelB, gamesArg, seedArg] = args;
const ok = (l) => BENCH_LEVELS.includes(l);
if (!ok(levelA) || !ok(levelB) || !(Number(gamesArg) > 0)) {
  console.error('Usage: node tools/bench.js [--solo] <levelA> <levelB> <games> [seed] [--jobs N]');
  console.error('Levels: ' + BENCH_LEVELS.join(', '));
  process.exit(1);
}
const games = Number(gamesArg);
const seed = seedArg === undefined ? 1 : Number(seedArg);

// Play games [lo, hi); returns plain counts so partial runs can be added up.
function run(lo, hi) {
  const r = { a: 0, b: 0, unf: 0, unfA: 0, turns: 0 };
  for (let i = lo; i < hi; i++) {
    let seats, levels;
    if (solo) {
      const seat = i % 4;
      seats = [seat];
      levels = [0, 1, 2, 3].map((k) => (k === seat ? levelA : levelB));
    } else {
      seats = i % 2 === 0 ? [0, 2] : [1, 3];
      levels = [0, 1, 2, 3].map((n) => (seats.includes(n) ? levelA : levelB));
    }
    aSeats = seats;
    const g = Game.createGame({ seed: seed + i, auto: true, levels: levels,
      map: MapGen ? MapGen.generate(seed + i, { realms: mapRealms }) : undefined });
    const winner = Game.playToEnd(g, MAX_TURNS);
    r.turns += g.turnCount;
    if (winner < 0) {
      r.unf++;
      if (seats.some((n) => g.states[n].length > 0)) r.unfA++;   // levelA still in
    }
    else if (seats.includes(winner)) r.a++;
    else r.b++;
  }
  return r;
}

if (process.env.BENCH_CHILD) {
  const [lo, hi] = process.env.BENCH_CHILD.split(',').map(Number);
  process.stdout.write('RESULT ' + JSON.stringify(run(lo, hi)) + '\n');
  process.exit(0);
}

function report(r, secs) {
  const decided = games - r.unf;
  const pct = (n) => (decided ? (100 * n / decided).toFixed(1) : '0.0') + '%';
  if (solo) {
    console.log(levelA + ' solo vs 3x ' + levelB + ': ' + r.a + ' wins, ' + pct(r.a) + ' (fair baseline 25.0%)');
    console.log('unfinished: ' + r.unf + (r.unf ? ' (' + levelA + ' still in: ' + r.unfA + ')' : ''));
  } else {
    console.log(levelA + ' (A): ' + r.a + ' wins, ' + pct(r.a));
    console.log(levelB + ' (B): ' + r.b + ' wins, ' + pct(r.b));
    if (r.unf) console.log('unfinished after ' + MAX_TURNS + ' turns: ' + r.unf + ' (' + levelA + ' still in: ' + r.unfA + ')');
  }
  console.log(games + ' games' + (mapKind ? ' on ' + mapKind + ' maps' : '') + ', seeds ' + seed + '..' + (seed + games - 1) +
    ', avg ' + (r.turns / games).toFixed(0) + ' turns, ' + secs.toFixed(1) + ' s' +
    (jobs > 1 ? ' (' + jobs + ' jobs)' : ''));
}

const start = Date.now();
if (jobs <= 1) {
  report(run(0, games), (Date.now() - start) / 1000);
} else {
  const { spawn } = require('child_process');
  const total = { a: 0, b: 0, unf: 0, unfA: 0, turns: 0 };
  let pending = 0;
  // interleave so every worker gets a similar mix of cheap and slow games
  const per = Math.ceil(games / jobs);
  for (let j = 0; j < jobs; j++) {
    const lo = j * per, hi = Math.min(games, lo + per);
    if (lo >= hi) continue;
    pending++;
    const child = spawn(process.execPath, [__filename].concat(process.argv.slice(2)), {
      env: Object.assign({}, process.env, { BENCH_CHILD: lo + ',' + hi }),
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', () => {
      const m = /RESULT (.*)/.exec(out);
      if (!m) { console.error('worker failed'); process.exit(1); }
      const r = JSON.parse(m[1]);
      for (const k of Object.keys(total)) total[k] += r[k];
      if (--pending === 0) report(total, (Date.now() - start) / 1000);
    });
  }
}

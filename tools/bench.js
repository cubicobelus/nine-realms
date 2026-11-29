'use strict';
/* Bot vs bot benchmark, no browser needed.
 *
 *   node tools/bench.js <levelA> <levelB> <games> [seed]
 *
 * Levels: easy, medium, hard, expert. Seats rotate every game: on even games
 * levelA holds red+orange and levelB holds blue+green, on odd games they swap.
 * Game i uses map seed (seed + i), so a run is reproducible.
 *
 *   node tools/bench.js --solo <level> <others> <games> [seed]
 *
 * Solo mode: one seat plays <level>, the other three play <others>. The solo
 * seat rotates (game i -> seat i % 4). Also accepts the bench-only level
 * "sweeper", "hunter" and "expert1" (frozen old Expert).
 * Env EXPERT_OPTS (JSON) overrides the new Expert switches.
 */
const Game = require('../src/game.js');
const Bots = require('../src/bots.js');
// Optional: EXPERT_OPTS='{"table":true,"strike":0.3}' overrides the Expert switches.
if (process.env.EXPERT_OPTS) Object.assign(Bots.EXPERT_OPTS, JSON.parse(process.env.EXPERT_OPTS));

if (process.env.HUNTER_OPTS) Object.assign(Bots.HUNTER_OPTS, JSON.parse(process.env.HUNTER_OPTS));
const LEVELS = ['easy', 'medium', 'hard', 'expert'];
const BENCH_LEVELS = LEVELS.concat('expert1', 'sweeper', 'hunter');
if (process.argv[2] === '--solo') {
  const [, , , solo, others, gArg, sArg] = process.argv;
  const ok = (l) => BENCH_LEVELS.includes(l);
  if (!ok(solo) || !ok(others) || !(Number(gArg) > 0)) {
    console.error('Usage: node tools/bench.js --solo <level> <others> <games> [seed]');
    process.exit(1);
  }
  const n = Number(gArg), sd = sArg === undefined ? 1 : Number(sArg);
  let w = 0, unf = 0, tt = 0;
  const t0 = Date.now();
  for (let i = 0; i < n; i++) {
    const seat = i % 4;
    const levels = [0, 1, 2, 3].map((k) => (k === seat ? solo : others));
    const g = Game.createGame({ seed: sd + i, auto: true, levels: levels });
    const win = Game.playToEnd(g, 3000);
    tt += g.turnCount;
    if (win < 0) unf++; else if (win === seat) w++;
  }
  const dec = n - unf;
  console.log(solo + ' solo vs 3x ' + others + ': ' + w + ' wins, ' +
    (dec ? (100 * w / dec).toFixed(1) : '0.0') + '% (fair baseline 25.0%)');
  console.log('unfinished: ' + unf);
  console.log(n + ' games, seeds ' + sd + '..' + (sd + n - 1) + ', avg ' +
    (tt / n).toFixed(0) + ' turns, ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s');
  process.exit(0);
}
const [, , levelA, levelB, gamesArg, seedArg] = process.argv;
if (!BENCH_LEVELS.includes(levelA) || !BENCH_LEVELS.includes(levelB) || !(Number(gamesArg) > 0)) {
  console.error('Usage: node tools/bench.js <levelA> <levelB> <games> [seed]');
  console.error('Levels: ' + LEVELS.join(', '));
  process.exit(1);
}
const games = Number(gamesArg);
const seed = seedArg === undefined ? 1 : Number(seedArg);
const MAX_TURNS = 3000;

const wins = { A: 0, B: 0 };
let unfinished = 0, turns = 0;
const start = Date.now();
for (let i = 0; i < games; i++) {
  const aSeats = i % 2 === 0 ? [0, 2] : [1, 3];
  const levels = [0, 1, 2, 3].map((n) => (aSeats.includes(n) ? levelA : levelB));
  const g = Game.createGame({ seed: seed + i, auto: true, levels: levels });
  const winner = Game.playToEnd(g, MAX_TURNS);
  turns += g.turnCount;
  if (winner < 0) unfinished++;
  else if (aSeats.includes(winner)) wins.A++;
  else wins.B++;
}
const secs = (Date.now() - start) / 1000;
const decided = games - unfinished;
const pct = (n) => (decided ? (100 * n / decided).toFixed(1) : '0.0') + '%';
console.log(levelA + ' (A): ' + wins.A + ' wins, ' + pct(wins.A));
console.log(levelB + ' (B): ' + wins.B + ' wins, ' + pct(wins.B));
if (unfinished) console.log('unfinished after ' + MAX_TURNS + ' turns: ' + unfinished);
console.log(games + ' games, seeds ' + seed + '..' + (seed + games - 1) +
  ', avg ' + (turns / games).toFixed(0) + ' turns, ' + secs.toFixed(1) + ' s');

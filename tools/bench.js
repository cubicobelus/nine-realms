'use strict';
/* Bot vs bot benchmark, no browser needed.
 *
 *   node tools/bench.js <levelA> <levelB> <games> [seed]
 *
 * Levels: easy, medium, hard, expert. Seats rotate every game: on even games
 * levelA holds red+orange and levelB holds blue+green, on odd games they swap.
 * Game i uses map seed (seed + i), so a run is reproducible.
 */
const Game = require('../src/game.js');
require('../src/bots.js');

const LEVELS = ['easy', 'medium', 'hard', 'expert'];
const [, , levelA, levelB, gamesArg, seedArg] = process.argv;
if (!LEVELS.includes(levelA) || !LEVELS.includes(levelB) || !(Number(gamesArg) > 0)) {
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

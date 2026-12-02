'use strict';
/* Duel: is a new bot version better than the current one?
 *
 *   node tools/duel.js <challenger> <champion> [games] [seed] [--jobs N] [--both]
 *
 * One challenger seat plays against three champions (the seat rotates every
 * game, seed + i is game i's map). An equal bot wins about 25%. Prints the
 * win rate with a 95% range and a verdict:
 *   BETTER      the whole 95% range is above 25%
 *   WORSE       the whole 95% range is below 25%
 *   NOT CLEAR   the range includes 25% (play more games, or call it a tie)
 * --both also plays the other way round (one champion vs three challengers);
 * if the challenger is really better, that number drops below 25%.
 * Env SEARCH_OPTS / EXPERT_OPTS / MEDIUM_OPTS pass through to bench.js.
 * --map wilds duels on Wilds maps. Levels are bench.js levels (easy, medium, hard, expert, expert2, leader, ...).
 */
const { spawnSync } = require('child_process');
const path = require('path');

let args = process.argv.slice(2);
const both = args.includes('--both');
let mapArgs = [];
const mi = args.indexOf('--map');
if (mi >= 0) { mapArgs = ['--map', args[mi + 1]]; args.splice(mi, 2); }
args = args.filter((a) => a !== '--both');
let jobs = '16';
const ji = args.indexOf('--jobs');
if (ji >= 0) { jobs = args[ji + 1]; args.splice(ji, 2); }
const [challenger, champion, gamesArg, seedArg] = args;
if (!challenger || !champion) {
  console.error('Usage: node tools/duel.js <challenger> <champion> [games] [seed] [--jobs N] [--both]');
  process.exit(1);
}
const games = Number(gamesArg) || 200;
const seed = seedArg === undefined ? 1 : Number(seedArg);
const bench = path.join(__dirname, 'bench.js');

function solo(one, three) {
  const r = spawnSync(process.execPath, [bench, '--solo', one, three, String(games), String(seed), '--jobs', jobs].concat(mapArgs),
    { encoding: 'utf8', env: process.env });
  if (r.status !== 0) { process.stderr.write(r.stderr || ''); process.exit(1); }
  const m = /: (\d+) wins/.exec(r.stdout);
  const u = /unfinished: (\d+)/.exec(r.stdout);
  const t = /avg (\d+) turns, ([\d.]+) s/.exec(r.stdout);
  return { wins: Number(m[1]), unf: u ? Number(u[1]) : 0, turns: t ? t[1] : '?', secs: t ? t[2] : '?' };
}

// Wilson 95% interval for k wins in n games.
function wilson(k, n) {
  if (!n) return [0, 1];
  const z = 1.96, p = k / n;
  const den = 1 + z * z / n;
  const mid = (p + z * z / (2 * n)) / den;
  const half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}
const pct = (v) => (100 * v).toFixed(1) + '%';

function leg(one, three) {
  const r = solo(one, three);
  const n = games - r.unf;
  const [lo, hi] = wilson(r.wins, n);
  const verdict = lo > 0.25 ? 'BETTER' : hi < 0.25 ? 'WORSE' : 'NOT CLEAR';
  console.log('1 ' + one + ' vs 3 ' + three + ': ' + r.wins + ' of ' + n + ' = ' + pct(n ? r.wins / n : 0) +
    '  (95% range ' + pct(lo) + ' to ' + pct(hi) + '; equal = 25%)  -> ' + one + ' ' + verdict +
    (r.unf ? '  [' + r.unf + ' unfinished]' : '') + '  [' + r.turns + ' turns avg, ' + r.secs + ' s]');
  return verdict;
}

console.log('Duel: ' + challenger + ' (challenger) vs ' + champion + ' (champion), ' + games +
  ' games, seeds ' + seed + '..' + (seed + games - 1));
const v = leg(challenger, champion);
if (both) leg(champion, challenger);
process.exitCode = 0;
if (v === 'BETTER') console.log('Verdict: ' + challenger + ' beats ' + champion + '.');
else if (v === 'WORSE') console.log('Verdict: ' + challenger + ' is worse than ' + champion + '.');
else console.log('Verdict: no clear difference at ' + games + ' games.');

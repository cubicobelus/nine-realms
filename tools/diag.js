'use strict';
/* Why do games end the way they do? Plays bot games (all four seats one
 * level, or a lineup) and reports how fast they are decided and whether the
 * nations behind fight the leader or each other.
 *
 *   node tools/diag.js <level | a,b,c,d> [games] [seed] [--jobs N]
 *
 * Strength = troops + 3 x income per turn; the leader is the strongest nation
 * at that moment. Reports:
 *   - how often the leader after round R goes on to win (how early it is decided)
 *   - the leader's average strength share by round
 *   - of the attacks made by nations that are NOT leading, the share aimed at
 *     the leader, against the share you would get by picking an enemy
 *     neighbour tile at random (if the first is not higher, nobody gangs up)
 *   - eliminations: in which round, and whether the leader did it
 *   - how many rounds games last
 */
const Game = require('../src/game.js');
const Bots = require('../src/bots.js');
require('../src/search.js');
const I = Bots.internals;

const MAX_TURNS = 3000;
const ROUNDS = [1, 2, 3, 5, 8, 10, 15];
let args = process.argv.slice(2);
let jobs = 1;
const ji = args.indexOf('--jobs');
if (ji >= 0) { jobs = Math.max(1, Number(args[ji + 1]) || 1); args.splice(ji, 2); }
const [lineupArg, gamesArg, seedArg] = args;
if (!lineupArg) { console.error('Usage: node tools/diag.js <level | a,b,c,d> [games] [seed] [--jobs N]'); process.exit(1); }
const lineup = lineupArg.includes(',') ? lineupArg.split(',') : [lineupArg, lineupArg, lineupArg, lineupArg];
const games = Number(gamesArg) || 200;
const seed = seedArg === undefined ? 40001 : Number(seedArg);

function strengths(g) {
  const S = [0, 0, 0, 0];
  let total = 0;
  for (let m = 0; m < 4; m++) {
    if (!g.states[m].length) continue;
    S[m] = Game.totalTroops(g, m) + 3 * Game.calculateReinforcements(g, m);
    total += S[m];
  }
  let leader = 0;
  for (let m = 1; m < 4; m++) if (S[m] > S[leader]) leader = m;
  return { S: S, total: total, leader: leader };
}

function playOne(i) {
  const g = Game.createGame({ seed: seed + i, auto: true, levels: lineup });
  const out = { winner: -1, rounds: 0, leaderAt: {}, shareAt: {}, atk: 0, atkLeader: 0, fair: 0, elims: [] };
  let leaderNow = strengths(g).leader;
  const elimSeen = new Set();
  g.onEvent = null;
  // Watch every battle through the event stream (bots emit 'attack').
  const realEmit = g.emit;
  g.emit = function (ev) {
    if (ev.type === 'attack' && ev.nation !== leaderNow && ev.defender !== undefined) {
      out.atk++;
      if (ev.defender === leaderNow) out.atkLeader++;
    }
    if (ev.type === 'eliminate' && !elimSeen.has(ev.defender)) {
      elimSeen.add(ev.defender);
      out.elims.push({ round: g.round, byLeader: ev.nation === leaderNow });
    }
    return realEmit.call(this, ev);
  };
  while (!g.over && g.turnCount < MAX_TURNS) {
    // before each turn: the leader, and the random-target baseline for this mover
    const st = strengths(g);
    leaderNow = st.leader;
    let next = g.current;
    do { next = (next + 1) % 4; } while (g.states[next].length === 0);
    if (next !== leaderNow) {
      let all = 0, lead = 0;
      for (const t of g.states[next]) {
        for (const e of I.enemyNeighbors(g, t, next)) { all++; if (g.owner[e] === leaderNow) lead++; }
      }
      if (all) out.fair += lead / all;
      out.moverTurns = (out.moverTurns || 0) + 1;
    }
    // the next turn starts a new round: record the end of this one
    if (g.round > 0 && next <= g.current && ROUNDS.includes(g.round)) {
      out.leaderAt[g.round] = st.leader;
      out.shareAt[g.round] = st.total ? st.S[st.leader] / st.total : 1;
    }
    Game.stepTurn(g);
  }
  out.winner = g.over ? g.result.winner : -1;
  out.rounds = g.round;
  return out;
}

function play(lo, hi) { const r = []; for (let i = lo; i < hi; i++) r.push(playOne(i)); return r; }

if (process.env.DIAG_CHILD) {
  const [lo, hi] = process.env.DIAG_CHILD.split(',').map(Number);
  process.stdout.write('RESULT ' + JSON.stringify(play(lo, hi)) + '\n');
  process.exit(0);
}

const pct = (v) => (100 * v).toFixed(1) + '%';
const t0 = Date.now();
function report(res) {
  const fin = res.filter((r) => r.winner >= 0);
  console.log('Diag: ' + lineup.join(', ') + ', ' + games + ' games, seeds ' + seed + '..' + (seed + games - 1) +
    (games - fin.length ? ', ' + (games - fin.length) + ' unfinished' : ''));
  const rs = fin.map((r) => r.rounds).sort((a, b) => a - b);
  const q = (p) => rs[Math.min(rs.length - 1, Math.floor(p * rs.length))];
  console.log('Length in rounds: fastest ' + rs[0] + ', 10% ' + q(0.1) + ', median ' + q(0.5) + ', 90% ' + q(0.9) +
    ', slowest ' + rs[rs.length - 1] + '; over by round 10: ' + pct(rs.filter((x) => x <= 10).length / rs.length));
  console.log('\nThe leader after round R goes on to win (a coin among 4 would be 25%):');
  for (const R of ROUNDS) {
    const have = fin.filter((r) => r.leaderAt[R] !== undefined);
    if (have.length < 20) continue;
    const k = have.filter((r) => r.leaderAt[R] === r.winner).length;
    const sh = have.reduce((a, r) => a + r.shareAt[R], 0) / have.length;
    console.log('  round ' + (R + '   ').slice(0, 3) + ': ' + (pct(k / have.length) + '      ').slice(0, 7) +
      ' (leader holds ' + pct(sh) + ' of all strength; ' + have.length + ' games still going)');
  }
  const atk = fin.reduce((a, r) => a + r.atk, 0), atkL = fin.reduce((a, r) => a + r.atkLeader, 0);
  const fair = fin.reduce((a, r) => a + r.fair, 0) / Math.max(1, fin.reduce((a, r) => a + (r.moverTurns || 0), 0));
  console.log('\nAttacks by nations that are behind: ' + pct(atkL / atk) + ' hit the leader; picking enemy border tiles at random would give ' +
    pct(fair) + '.');
  console.log('  ' + (atkL / atk > fair + 0.02 ? 'They lean toward the leader.' : atkL / atk < fair - 0.02 ? 'They avoid the leader (they pick on each other).' : 'About random: nobody targets the leader on purpose.'));
  const el = [0, 1, 2].map((k) => fin.map((r) => r.elims[k]).filter(Boolean));
  console.log('\nEliminations:');
  ['1st', '2nd', '3rd'].forEach((name, k) => {
    const e = el[k];
    if (!e.length) return;
    const rr = e.map((x) => x.round).sort((a, b) => a - b);
    console.log('  ' + name + ': median round ' + rr[Math.floor(rr.length / 2)] + ', by the leader ' + pct(e.filter((x) => x.byLeader).length / e.length));
  });
  console.log(((Date.now() - t0) / 1000).toFixed(1) + ' s');
}

if (jobs <= 1) report(play(0, games));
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
      env: Object.assign({}, process.env, { DIAG_CHILD: lo + ',' + hi }), stdio: ['ignore', 'pipe', 'inherit'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', () => {
      const m = /RESULT (.*)/.exec(out);
      if (!m) { console.error('worker failed'); process.exit(1); }
      parts[j] = JSON.parse(m[1]);
      if (--pending === 0) report([].concat.apply([], parts.filter(Boolean)));
    });
  }
}

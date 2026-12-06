'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Game = require('../src/game.js');
const Bots = require('../src/bots.js');
const Search = require('../src/search.js');

// ---- helpers --------------------------------------------------------------
function blankGame(seed) {
  const g = Game.createGame({ seed: seed || 1 });
  for (const t of Game.ALL_TILES) { g.owner[t] = Game.SPACE; g.troops[t] = 0; }
  g.states = [[], [], [], []];
  return g;
}
function give(g, n, tiles, troops) {
  for (const t of tiles) { g.owner[t] = n; g.states[n].push(t); g.troops[t] = troops === undefined ? 1 : troops; }
}
// Put the player (red) in the action phase with no reinforcements left.
function toActions(g) {
  g.current = 0;
  Game.startPlayerTurn(g);
  while (g.phase === 'reinforce' || g.phase === 'picker') {
    if (g.phase === 'picker') Game.pickerConfirm(g, g.picker.max);
    else Game.clickTile(g, g.states[0][0]);
  }
  assert.equal(g.phase, 'actions');
}
function ownedTilesConnected(g) {
  const tiles = Game.ALL_TILES.filter((t) => g.owner[t] >= 0);
  const seen = new Set([tiles[0]]);
  const stack = [tiles[0]];
  while (stack.length) {
    const c = stack.pop();
    for (const d of Game.DIRS) {
      const nb = c + d;
      if (Game.isValidTerritory(nb) && g.owner[nb] >= 0 && !seen.has(nb)) { seen.add(nb); stack.push(nb); }
    }
  }
  return seen.size === tiles.length;
}

// ---- odds -----------------------------------------------------------------
test('round_outcomes 3 attackers vs 2 defenders: 2890/2611/2275 of 7776', () => {
  const counts = {};
  for (const [al, dl, p] of Bots.roundOutcomes(3, 2)) counts[al + ',' + dl] = Math.round(p * 7776);
  assert.equal(counts['0,2'], 2890);   // attacker wins both
  assert.equal(counts['1,1'], 2611);
  assert.equal(counts['2,0'], 2275);   // defender wins both
});

test('attack win probability: 2v1 about 0.4167 and 3v2 about 0.363', () => {
  assert.ok(Math.abs(Bots.attackWinProbability(2, 1) - 0.4167) < 0.001);
  assert.ok(Math.abs(Bots.attackWinProbability(3, 2) - 0.363) < 0.002);
});

test('edge cases of the odds solver', () => {
  assert.equal(Bots.attackWinProbability(5, 0), 1);
  assert.equal(Bots.attackWinProbability(1, 3), 0);
  assert.equal(Bots.expectedSurvivingAttackers(1, 3), 0);
  const s = Bots.expectedSurvivingAttackers(10, 3);
  assert.ok(s > 1 && s <= 10);
});

test('a large stack (400 vs 300) does not throw', () => {
  assert.doesNotThrow(() => {
    const p = Bots.attackWinProbability(400, 300);
    assert.ok(p > 0.99 && p <= 1);
    Bots.expectedSurvivingAttackers(400, 300);
  });
});

// ---- map and economy --------------------------------------------------------
test('map generation: owned tiles are connected for 50 seeds', () => {
  for (let seed = 1; seed <= 50; seed++) {
    const g = Game.createGame({ seed });
    assert.ok(ownedTilesConnected(g), 'seed ' + seed);
    for (let n = 0; n < 4; n++) {
      for (const t of g.states[n]) {
        assert.equal(g.owner[t], n);
        assert.ok(g.troops[t] >= 1 && g.troops[t] <= 5);
      }
    }
  }
});

test('same seed gives the same map', () => {
  const a = Game.createGame({ seed: 77 }), b = Game.createGame({ seed: 77 });
  assert.deepEqual(Array.from(a.owner), Array.from(b.owner));
  assert.deepEqual(a.troops, b.troops);
});

test('continent bonus values match the border-edge formula', () => {
  const byName = {};
  for (const c of Game.CONTINENTS) {
    const set = new Set(c.tiles);
    let edges = 0;
    for (const t of c.tiles) for (const d of Game.DIRS) {
      const nb = t + d;
      if (nb >= 11 && nb <= 99 && nb % 10 !== 0 && !set.has(nb)) edges++;
    }
    assert.equal(c.bonus, Math.max(2, Math.floor(edges / 2)), c.name);
    byName[c.name] = c.bonus;
  }
  assert.equal(byName['Ashwood'], 3);        // corner
  assert.equal(byName['Boreal Reach'], 4);   // edge
  assert.equal(byName['Meridian'], 6);       // centre
});

// Hand every unowned tile except `keepSpace` to green, so continents are not
// accidentally "all space".
function fillRest(g, keepSpace) {
  for (const t of Game.ALL_TILES) {
    if (g.owner[t] === Game.SPACE && t !== keepSpace) give(g, 3, [t], 1);
  }
}

test('reinforcements: 3 + territories/3, plus continent bonuses', () => {
  const g = blankGame();
  give(g, 0, [11, 14, 17, 41, 44, 47]);
  fillRest(g);
  assert.equal(Game.calculateReinforcements(g, 0), 3 + 2);
  const h = blankGame();
  give(h, 0, [11, 12, 13, 21, 22, 23, 31, 32, 33]);          // all of Ashwood (+3)
  fillRest(h);
  assert.equal(Game.calculateReinforcements(h, 0), 3 + 3 + 3);
  // neutral space inside a block does not stop the block counting
  const k = blankGame();
  give(k, 0, [11, 12, 13, 21, 23, 31, 32, 33]);              // 22 is space
  fillRest(k, 22);
  assert.equal(Game.calculateReinforcements(k, 0), 3 + 2 + 3);
  // an empty nation still gets the minimum of 3
  assert.equal(Game.calculateReinforcements(blankGame(), 1), 3);
});

// ---- fortify and attack rules ---------------------------------------------------
test('fortify is refused between disconnected own tiles', () => {
  const g = blankGame();
  give(g, 0, [11, 12], 6);
  give(g, 0, [55], 3);
  give(g, 1, [99], 3);
  toActions(g);
  const t11 = g.troops[11], t12 = g.troops[12];
  assert.ok(Game.pressFortify(g));
  Game.clickTile(g, 12);
  assert.equal(g.phase, 'fortifyTo');
  Game.clickTile(g, 55);
  assert.equal(g.phase, 'fortifyTo', 'stays on the same step');
  assert.match(g.statusLines[g.statusLines.length - 1], /not connected/);
  assert.equal(g.troops[12], t12);
  assert.equal(g.troops[55], 3);
  // a connected target works
  Game.clickTile(g, 11);
  assert.equal(g.phase, 'picker');
  Game.pickerConfirm(g, 2);
  assert.equal(g.troops[11], t11 + 2);
  assert.equal(g.troops[12], t12 - 2);
  assert.equal(g.phase, 'actions');
});

test('B-2: attack is refused once fortify has started, even if cancelled', () => {
  const g = blankGame();
  give(g, 0, [11, 12], 6);
  give(g, 1, [13], 2);
  toActions(g);
  assert.ok(Game.canAttack(g));
  assert.ok(Game.pressFortify(g));
  assert.ok(Game.cancel(g));
  assert.equal(g.phase, 'actions');
  assert.equal(Game.canAttack(g), false);
  assert.equal(Game.pressAttack(g), false);
  assert.equal(g.phase, 'actions');
  assert.ok(Game.pressFortify(g), 'fortify again is allowed');
});

test('B-2: invalid fortify clicks change nothing but the message', () => {
  const g = blankGame();
  give(g, 0, [11, 12, 13], 4);
  give(g, 1, [14], 4);
  toActions(g);
  const before = g.troops.slice();
  Game.pressFortify(g);
  Game.clickTile(g, 14);                      // not mine
  assert.equal(g.phase, 'fortifyFrom');
  Game.clickTile(g, 11);
  Game.clickTile(g, 11);                      // same tile as target
  assert.equal(g.phase, 'fortifyTo');
  Game.clickTile(g, 14);                      // enemy tile
  assert.equal(g.phase, 'fortifyTo');
  assert.deepEqual(g.troops, before);
});

test('B-4: cancel steps back one level; conquest picker cannot be cancelled', () => {
  const g = blankGame();
  give(g, 0, [11, 12], 6);
  give(g, 1, [13], 1);
  toActions(g);
  Game.pressAttack(g);
  assert.equal(g.phase, 'attackFrom');
  Game.clickTile(g, 12);
  assert.equal(g.phase, 'attackTo');
  assert.deepEqual(Game.attackTargets(g), [13]);
  assert.ok(Game.cancel(g));
  assert.equal(g.phase, 'attackFrom');
  assert.ok(Game.cancel(g));
  assert.equal(g.phase, 'actions');
  assert.equal(Game.canAttack(g), true, 'cancelling an attack keeps attack available');
  // reinforce picker -> choose another tile
  const h = blankGame();
  give(h, 0, [11, 12], 3);
  give(h, 1, [13], 1);
  h.current = 0;
  Game.startPlayerTurn(h);
  Game.clickTile(h, 11);
  assert.equal(h.phase, 'picker');
  h.picker.typed = '2';
  assert.ok(Game.escapeKey(h));               // first Escape clears the digits
  assert.equal(h.phase, 'picker');
  assert.equal(h.picker.typed, '');
  assert.ok(Game.escapeKey(h));               // second one cancels
  assert.equal(h.phase, 'reinforce');
});

test('B-1: game over locks the board and the buttons', () => {
  const g = blankGame();
  give(g, 0, [11], 60);
  give(g, 1, [12], 1);
  toActions(g);
  Game.pressAttack(g);
  Game.clickTile(g, 11);
  Game.clickTile(g, 12);
  assert.equal(g.phase, 'picker');
  assert.equal(Game.canCancel(g), false);
  assert.equal(Game.cancel(g), false);
  Game.pickerConfirm(g, 5);
  assert.equal(g.over, true);
  assert.equal(g.phase, 'over');
  assert.match(g.result.text, /YOU WIN/);
  const snapshot = g.troops.slice();
  assert.equal(Game.pressAttack(g), false);
  assert.equal(Game.pressFortify(g), false);
  assert.equal(Game.pressEndTurn(g), false);
  Game.clickTile(g, 11); Game.clickTile(g, 12);
  assert.deepEqual(g.troops, snapshot);
  assert.match(g.statusLines[0], /YOU WIN/);
});

// recorded from the one-pass Expert before the search existed (bench: 556 wins in 2000 solo games vs expert1, seed 5001)
const EXPERT2_SIGNATURE = [[2, 50, 7152], [1, 70, 5962], [2, 42, 5194]];
// The frozen bot checks use the old free deal (no start caps), so the
// recorded games stay valid and any change in them means the bots changed.
const FREE_GRID = Object.assign({}, Game.GRID, { startCaps: { realms: 1e9, troops: 1e9 } });

// ---- bots --------------------------------------------------------------------
test('headless Auto game (4 expert bots) finishes with one winner', () => {
  const g = Game.createGame({ seed: 12345, auto: true });
  Game.beginGame(g);
  const winner = Game.playToEnd(g, 4000);
  assert.ok(winner >= 0, 'finished');
  assert.equal(g.over, true);
  const alive = [0, 1, 2, 3].filter((n) => g.states[n].length > 0);
  assert.deepEqual(alive, [winner]);
  assert.match(g.result.text, /wins the auto game/);
});

test('every bot level plays a full game without error', () => {
  for (const level of ['easy', 'medium', 'hard', 'expert']) {
    const g = Game.createGame({ seed: 5, auto: true, levels: [level, level, level, level] });
    assert.doesNotThrow(() => Game.playToEnd(g, 600), level);
  }
});

test('easy bot fortify makes 1 to 3 moves', () => {
  const seen = new Set();
  for (let seed = 1; seed <= 60; seed++) {
    const g = blankGame(seed);
    give(g, 1, [11, 12, 13, 21, 22, 23], 20);
    const lines = [];
    g.log = (m) => lines.push(m);
    Bots.fortifyEasy(g, 1);
    assert.ok(lines.length >= 1 && lines.length <= 3);
    seen.add(lines.length);
    assert.equal(Game.totalTroops(g, 1), 120, 'troops are conserved');
  }
  assert.ok(seen.has(2) || seen.has(3), 'sometimes more than one move');
});

test('medium bot fortify repeats until no interior source is left (cap 10)', () => {
  const block = [44, 45, 46, 54, 55, 56, 64, 65, 66];
  const g = blankGame();
  give(g, 1, block, 1);
  g.troops[55] = 10;                          // only interior tile
  const lines = [];
  g.log = (m) => lines.push(m);
  Bots.fortifyMedium(g, 1);
  assert.equal(lines.length, 3);              // 10 -> 7 -> 4 -> 1
  assert.equal(g.troops[55], 1);
  assert.equal(Game.totalTroops(g, 1), 18);

  const h = blankGame();
  give(h, 1, block, 1);
  h.troops[55] = 100;
  const lines2 = [];
  h.log = (m) => lines2.push(m);
  Bots.fortifyMedium(h, 1);
  assert.equal(lines2.length, 10);            // capped
  assert.equal(h.troops[55], 100 - 30);
});

test('bot turn on a fresh map keeps troop and ownership books consistent', () => {
  const g = Game.createGame({ seed: 9, auto: true });
  Game.beginGame(g);
  for (let i = 0; i < 40 && !g.over; i++) {
    Game.stepTurn(g);
    let count = 0;
    for (let n = 0; n < 4; n++) {
      for (const t of g.states[n]) { assert.equal(g.owner[t], n); assert.ok(g.troops[t] >= 1); count++; }
    }
    assert.equal(count, Game.ALL_TILES.filter((t) => g.owner[t] >= 0).length);
  }
});

test('medium fortify never moves between unconnected tiles', () => {
  const g = blankGame(5);
  // Two separate red groups: a big interior island and a small frontline strip.
  give(g, 0, [11, 12, 13, 21, 22, 23, 31, 32, 33], 1);
  g.troops[22] = 9;                       // interior of the island, no enemy contact
  give(g, 0, [16, 17], 1);
  g.troops[16] = 2;
  give(g, 1, [15, 18, 26, 27], 1);        // enemy next to the strip
  const before = g.troops[22];
  Bots.fortifyMedium(g, 0);
  assert.equal(g.troops[22], before, 'stack in the other group must not move');
  assert.equal(g.troops[16] + g.troops[17], 3);
});

test('medium fortify falls back to the next connected source', () => {
  const g = blankGame(5);
  // Group 1: 3x3 block, interior 33 holds 5. Listed first so its corner is the target.
  give(g, 0, [22, 23, 24, 32, 33, 34, 42, 43, 44], 1);
  g.troops[33] = 5;
  // Group 2: bigger interior stack that is NOT connected to group 1.
  give(g, 0, [61, 62, 63, 71, 72, 73, 81, 82, 83], 1);
  g.troops[72] = 20;
  Bots.fortifyMedium(g, 0);
  assert.equal(g.troops[72], 20, 'unconnected bigger stack untouched');
  assert.ok(g.troops[33] < 5, 'connected interior stack was used');
});

test('medium takes everything forward when the source has nothing left to guard', () => {
  const g = blankGame(5);
  give(g, 0, [44], 30);
  give(g, 1, [45], 1);
  assert.equal(Bots.decideBotConquestTroops(g, 0, 44, 45, 29, 'medium'), 28);
  give(g, 1, [34], 5);                    // an enemy still borders the source
  assert.equal(Bots.decideBotConquestTroops(g, 0, 44, 45, 29, 'medium'), 1);
});

test('medium reinforces the front tile with the best shot', () => {
  const g = blankGame(5);
  give(g, 0, [22, 23, 24], 3);
  g.troops[22] = 8;                       // biggest stack, but faces only space
  give(g, 1, [25], 2);
  give(g, 2, [13], 9);
  assert.equal(Bots.chooseMediumReinforcementSquare(g, 0), 24);  // 3 - 2 beats 3 - 9
});

test('medium games never stall: every medium vs medium and medium vs easy game ends', () => {
  for (let i = 0; i < 40; i++) {
    const levels = i % 2 ? ['medium', 'easy', 'medium', 'easy'] : ['medium', 'medium', 'medium', 'medium'];
    const g = Game.createGame({ seed: 300 + i, auto: true, levels: levels });
    const w = Game.playToEnd(g, 3000);
    const mediumLeft = [0, 1, 2, 3].some((n) => levels[n] === 'medium' && g.states[n].length > 0);
    assert.ok(w >= 0 || !mediumLeft, 'seed ' + (300 + i));
  }
});

test('round counter: 1 on the first turn, +1 each pass through the nations still in', () => {
  const g = Game.createGame({ seed: 11, auto: true, levels: ['easy', 'easy', 'easy', 'easy'] });
  assert.equal(g.round, 0);
  Game.stepTurn(g);
  assert.equal(g.round, 1);
  for (let i = 0; i < 3; i++) Game.stepTurn(g);
  assert.equal(g.round, 1, 'blue, orange, green are still round 1');
  Game.stepTurn(g);
  assert.equal(g.round, 2);
  // with blue and green out, red then orange make a round
  const h = Game.createGame({ seed: 11, auto: true, levels: ['easy', 'easy', 'easy', 'easy'] });
  h.states[1] = []; h.states[3] = [];
  Game.stepTurn(h); Game.stepTurn(h);
  assert.deepEqual([h.current, h.round], [2, 1]);
  Game.stepTurn(h);
  assert.deepEqual([h.current, h.round], [0, 2]);
  assert.equal(Game.cloneGame(h, 1).round, 2);
});

test('bot actions emit events', () => {
  const g = Game.createGame({ seed: 3, auto: true, levels: ['easy', 'medium', 'hard', 'expert'] });
  Game.beginGame(g);
  for (let i = 0; i < 8; i++) Game.stepTurn(g);
  const types = new Set(g.events.map((e) => e.type));
  assert.ok(types.has('place') || types.has('attack') || types.has('move'));
  assert.ok(g.events.length <= 30);
});

test('sweeper level plays a full game', () => {
  const g = Game.createGame({ seed: 4, auto: true, levels: ['sweeper', 'easy', 'easy', 'easy'] });
  const w = Game.playToEnd(g, 3000);
  assert.ok(w >= 0);
});

test('expert1 (frozen old Expert) still scores 119/81 against hard (200 games, seed 1)', () => {
  let a = 0, b = 0;
  for (let i = 0; i < 200; i++) {
    const aSeats = i % 2 === 0 ? [0, 2] : [1, 3];
    const levels = [0, 1, 2, 3].map((n) => (aSeats.includes(n) ? 'expert1' : 'hard'));
    const g = Game.createGame({ seed: 1 + i, auto: true, map: FREE_GRID, levels: levels });
    const w = Game.playToEnd(g, 3000);
    if (aSeats.includes(w)) a++; else b++;
  }
  assert.deepEqual([a, b], [119, 81]);
});

test('Expert with every switch off plays exactly like expert1', () => {
  const o = Bots.EXPERT_OPTS, saved = Object.assign({}, o);
  try {
    for (const k of ['table', 'exposure', 'timing', 'choke']) o[k] = false;
    for (const seed of [3, 4, 5]) {
      const a = Game.createGame({ seed: seed, auto: true, levels: ['expert2', 'expert1', 'expert2', 'expert1'] });
      const b = Game.createGame({ seed: seed, auto: true, levels: ['expert1', 'expert1', 'expert1', 'expert1'] });
      assert.equal(Game.playToEnd(a, 3000), Game.playToEnd(b, 3000));
      assert.equal(a.turnCount, b.turnCount);
      assert.deepEqual(a.troops, b.troops);
    }
  } finally { Object.assign(o, saved); }
});

test('expert2 is deterministic for a seed', () => {
  const run = () => {
    const g = Game.createGame({ seed: 21, auto: true, levels: ['expert2', 'expert2', 'hard', 'expert1'] });
    const w = Game.playToEnd(g, 3000);
    return [w, g.turnCount, Array.from(g.troops), Array.from(g.owner)];
  };
  assert.deepEqual(run(), run());
});

test('hunter and expert1 play a full game but are not offered in the UI', () => {
  for (const level of ['hunter', 'expert1']) {
    const g = Game.createGame({ seed: 6, auto: true, levels: [level, 'hard', 'hard', 'hard'] });
    assert.ok(Game.playToEnd(g, 3000) >= 0, level);
  }
  const ui = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/ui.js'), 'utf8');
  const modes = ui.slice(ui.indexOf('const MODES'), ui.indexOf('];', ui.indexOf('const MODES')));
  for (const hidden of ['hunter', 'expert1', 'sweeper']) assert.ok(!modes.includes(hidden), hidden);
});

// ---- search Expert --------------------------------------------------------------
function withSearch(opts, fn) {
  const o = Search.SEARCH_OPTS, saved = Object.assign({}, o);
  Object.assign(o, { timeMs: 0 }, opts);
  try { return fn(); } finally { Object.assign(o, saved); }
}

test('expert2 (frozen one-pass Expert) plays the same fixed games as before', () => {
  const sig = [];
  for (const seed of [11, 12, 13]) {
    const g = Game.createGame({ seed: seed, auto: true, map: FREE_GRID, levels: ['expert2', 'expert1', 'expert2', 'hard'] });
    const w = Game.playToEnd(g, 3000);
    sig.push([w, g.turnCount, Array.from(g.troops).reduce((a, b, i) => a + b * (i + 1), 0)]);
  }
  assert.deepEqual(sig, EXPERT2_SIGNATURE);
});

test('expert2 ignores the search and equals Expert with the search unloaded', () => {
  const run = (levels) => {
    const g = Game.createGame({ seed: 14, auto: true, levels: levels });
    return [Game.playToEnd(g, 3000), g.turnCount, Array.from(g.troops)];
  };
  const saved = Bots.searchHook;
  const a = run(['expert2', 'expert2', 'hard', 'expert1']);
  Bots.searchHook = null;
  const b = run(['expert', 'expert', 'hard', 'expert1']);
  Bots.searchHook = saved;
  assert.deepEqual(a, b);
});

test('cloneGame copies the rules state and playing the copy leaves the real game alone', () => {
  const g = Game.createGame({ seed: 31, auto: true, levels: ['expert2', 'hard', 'hard', 'hard'] });
  for (let i = 0; i < 6; i++) Game.stepTurn(g);
  const before = JSON.stringify([Array.from(g.owner), g.troops, g.states, g.current, g.turnCount, g.seed]);
  const events = g.events.length, rngProbe = Game.mulberry32(g.seed);
  const c = Game.cloneGame(g, 99);
  assert.deepEqual(Array.from(c.owner), Array.from(g.owner));
  assert.deepEqual(c.troops, g.troops);
  assert.deepEqual(c.states, g.states);
  c.levels = ['rollout', 'rollout', 'rollout', 'rollout'];
  for (let i = 0; i < 12; i++) Game.stepTurn(c);
  assert.equal(c.events.length, 0, 'copy keeps no events');
  assert.notDeepEqual(c.troops, g.troops);
  const after = JSON.stringify([Array.from(g.owner), g.troops, g.states, g.current, g.turnCount, g.seed]);
  assert.equal(after, before);
  assert.equal(g.events.length, events);
  void rngProbe;
});

test('search Expert is deterministic for a seed', () => {
  const run = () => withSearch({ plans: 6, rollouts: 4, depth: 4 }, () => {
    const g = Game.createGame({ seed: 41, auto: true, levels: ['expert', 'expert2', 'hard', 'expert2'] });
    const w = Game.playToEnd(g, 3000);
    return [w, g.turnCount, Array.from(g.troops), Array.from(g.owner)];
  });
  assert.deepEqual(run(), run());
});

test('search never changes the real game outside the chosen plan (first plan = expert2 turn)', () => {
  const g = Game.createGame({ seed: 51, auto: true, levels: ['expert', 'expert', 'expert', 'expert'] });
  const plans = Search.buildPlans(g, 0, 40);
  assert.ok(plans.length > 1);
  const a = Game.cloneGame(g, 7), b = Game.cloneGame(g, 7);
  a.levels = ['expert2', 'expert2', 'expert2', 'expert2'];
  Bots.internals.botTurnAs(a, 0, 'expert2');
  Search.applyPlan(b, 0, plans[0]);
  assert.deepEqual(a.troops, b.troops);
  assert.deepEqual(Array.from(a.owner), Array.from(b.owner));
});

test('a full game with 4 search Experts finishes', () => {
  withSearch({ plans: 6, rollouts: 3, depth: 4 }, () => {
    const g = Game.createGame({ seed: 61, auto: true });
    const w = Game.playToEnd(g, 4000);
    assert.ok(w >= 0);
    assert.deepEqual([0, 1, 2, 3].filter((n) => g.states[n].length > 0), [w]);
  });
});

test('leader search: the strongest rival counts against the score, only for the leader level', () => {
  const g = blankGame(3);
  give(g, 0, [11, 12, 13], 5);
  give(g, 1, [15, 16, 17], 20);              // one big rival
  give(g, 2, [31, 32], 2);
  const plain = Search.evaluate(g, 0, 0);
  const lead = Search.evaluate(g, 0, 0, 1.0);
  assert.ok(lead < plain, 'a strong rival lowers the score');
  const h = Game.createGame({ seed: 21, auto: true, levels: ['leader', 'expert', 'expert', 'expert'] });
  withSearch({ plans: 4, rollouts: 2, depth: 4 }, () => {
    const w = Game.playToEnd(h, 3000);
    assert.ok(w >= 0);
  });
});

// ---- any map shape -----------------------------------------------------------
// A small irregular map: 30 tiles on a ring, every third tile also linked across,
// ragged sides (some tiles have an open coast side), four continents of 7-8 tiles.
function ringMap() {
  const N = 30, sides = [];
  for (let t = 0; t < N; t++) {
    const s = [(t + 1) % N, (t + N - 1) % N];
    if (t % 3 === 0) s.push((t + 15) % N);
    if (t % 4 === 0) s.push(-1);                 // coast
    sides.push(s);
  }
  // make links two-way
  for (let t = 0; t < N; t++) for (const nb of sides[t]) if (nb >= 0 && sides[nb].indexOf(t) < 0) sides[nb].push(t);
  const tiles = [];
  for (let t = 0; t < N; t++) tiles.push(t);
  const valid = new Uint8Array(N).fill(1);
  const continents = [[0, 8], [8, 15], [15, 23], [23, 30]].map(([a, b], i) => ({
    name: 'Region ' + (i + 1), color: 'gray', tiles: tiles.slice(a, b) }));
  return Game.finishMap({ name: 'ring', size: N, tiles: tiles, valid: valid, sides: sides, continents: continents });
}

test('the classic grid map has the old neighbour order and continent bonuses', () => {
  const m = Game.GRID;
  assert.deepEqual(m.sides[11], [12, -1, 21, -1]);
  assert.deepEqual(m.nbrs[55], [56, 54, 65, 45]);
  assert.deepEqual(m.continents.map((c) => c.bonus), Game.CONTINENTS.map((c) => c.bonus));
  assert.equal(m.tiles.length, 81);
});

test('a non-grid map: continent bonuses come from border edges', () => {
  const m = ringMap();
  for (const c of m.continents) assert.ok(c.bonus >= 2);
  // links are two-way
  for (const t of m.tiles) for (const nb of m.nbrs[t]) assert.ok(m.nbrs[nb].indexOf(t) >= 0);
});

test('every bot level plays full games on a non-grid map with consistent books', () => {
  const m = ringMap();
  for (const level of ['easy', 'medium', 'hard', 'expert2']) {
    for (let seed = 1; seed <= 5; seed++) {
      const g = Game.createGame({ seed: seed, auto: true, map: m, levels: [level, level, level, level] });
      Game.beginGame(g);
      for (let i = 0; i < 400 && !g.over; i++) {
        Game.stepTurn(g);
        for (let n = 0; n < 4; n++) for (const t of g.states[n]) { assert.equal(g.owner[t], n); assert.ok(g.troops[t] >= 1); }
      }
    }
  }
  withSearch({ plans: 4, rollouts: 2, depth: 4 }, () => {
    const g = Game.createGame({ seed: 7, auto: true, map: m, levels: ['expert', 'hard', 'medium', 'easy'] });
    assert.ok(Game.playToEnd(g, 3000) >= 0);
  });
});

test('attack targets follow the map links on a non-grid map', () => {
  const m = ringMap();
  const g = Game.createGame({ seed: 3, map: m });
  for (const t of m.tiles) { g.owner[t] = Game.SPACE; g.troops[t] = 0; }
  g.states = [[], [], [], []];
  give(g, 0, [0], 10);
  give(g, 1, [15, 1], 2);                      // 15 is linked across the ring to 0
  give(g, 2, [5], 2);                          // not next to 0
  g.sel = 0;
  assert.deepEqual(Game.attackTargets(g).sort((a, b) => a - b), [1, 15]);
});

// ---- Wilds maps -----------------------------------------------------------------
const MapGen = require('../src/mapgen.js');

test('wilds maps: same seed same map, every realm reachable, links two-way', () => {
  for (let seed = 1; seed <= 25; seed++) {
    const m = MapGen.generate(seed);
    const again = MapGen.generate(seed);
    assert.deepEqual(m.nbrs, again.nbrs, 'seed ' + seed + ' repeats');
    assert.deepEqual(m.names, again.names);
    assert.ok(m.size >= 30 && m.size <= 60, 'realm count ' + m.size);
    for (const t of m.tiles) for (const nb of m.nbrs[t]) assert.ok(m.nbrs[nb].indexOf(t) >= 0);
    const seen = new Set([0]), stack = [0];
    while (stack.length) for (const nb of m.nbrs[stack.pop()]) if (!seen.has(nb)) { seen.add(nb); stack.push(nb); }
    assert.equal(seen.size, m.size, 'seed ' + seed + ' connected');
    assert.equal(new Set(m.names).size, m.size, 'names unique');
  }
});

test('wilds maps: continents cover every realm once, at least 3 realms each, bonus 2+', () => {
  for (let seed = 1; seed <= 25; seed++) {
    const m = MapGen.generate(seed);
    const all = [];
    for (const c of m.continents) {
      assert.ok(c.tiles.length >= 3, 'seed ' + seed + ' ' + c.name);
      assert.ok(c.bonus >= 2);
      all.push(...c.tiles);
    }
    assert.deepEqual(all.sort((a, b) => a - b), m.tiles);
  }
});

test('wilds maps: the badge point of each realm lies inside it', () => {
  const m = MapGen.generate(3), w = m.wilds;
  for (const t of m.tiles) {
    const [x, y] = w.centroid[t];
    assert.equal(w.cells[Math.floor(y / w.CELL) * w.GW + Math.floor(x / w.CELL)], t);
  }
});

test('wilds games: every realm is dealt to a nation, games finish, names in messages', () => {
  const m = MapGen.generate(11);
  const g = Game.createGame({ seed: 11, map: m, auto: true, levels: ['hard', 'medium', 'easy', 'hard'] });
  for (const t of m.tiles) assert.ok(g.owner[t] >= 0, 'no neutral space on wilds');
  assert.equal(Game.tileName(g, 0), m.names[0]);
  assert.equal(Game.tileName(Game.createGame({ seed: 1 }), 45), '45');
  assert.ok(Game.playToEnd(g, 3000) >= 0);
});

// ---- quick play (the UI's default) ---------------------------------------------
function quickGame() {
  const g = blankGame(4);
  g.quick = true;
  return g;
}

test('quick play: click places 1 reinforcement, Shift-click places all', () => {
  const g = quickGame();
  give(g, 0, [11, 12], 3);
  give(g, 1, [13], 1);
  g.current = 0;
  Game.startPlayerTurn(g);
  const pool = g.pool;
  Game.clickTile(g, 11);
  assert.equal(g.troops[11], 4);
  assert.equal(g.pool, pool - 1);
  assert.equal(g.phase, 'reinforce');
  Game.clickTile(g, 12, { shift: true });
  assert.equal(g.troops[12], 3 + pool - 1);
  assert.equal(g.phase, 'actions');
  Game.clickTile(g, 13);                       // enemy: nothing placed, no crash
});

test('quick play: click your tile then an enemy attacks; Shift moves all in and keeps going', () => {
  const g = quickGame();
  give(g, 0, [11], 40);
  give(g, 0, [31], 2);                         // not touching any enemy
  give(g, 1, [12, 13], 1);
  give(g, 2, [55], 1);                         // keeps the game going
  toActions(g);
  Game.clickTile(g, 11);
  assert.equal(g.phase, 'attackTo');
  assert.equal(g.sel, 11);
  Game.clickTile(g, 55);                       // not next to 11: selection kept
  assert.equal(g.phase, 'attackTo');
  assert.equal(g.sel, 11);
  Game.clickTile(g, 12, { shift: true });      // 40 vs 1 always wins
  assert.equal(g.owner[12], 0);
  assert.equal(g.troops[11], 1, 'all but one moved in');
  assert.equal(g.phase, 'attackTo', 'still attacking');
  assert.equal(g.sel, 12, 'from the conquered tile');
  Game.clickTile(g, 13, { shift: true });
  assert.equal(g.owner[13], 0);
  // nothing left next to 13: back to the menu
  assert.equal(g.phase, 'actions');
});

test('quick play: switch source, deselect, a plain click asks how many move in, Escape goes to the menu', () => {
  const g = quickGame();
  give(g, 0, [11, 22], 30);
  give(g, 1, [12, 21, 23], 1);
  give(g, 2, [55], 1);
  toActions(g);
  Game.clickTile(g, 11);
  Game.clickTile(g, 22);
  assert.equal(g.sel, 22, 'switched');
  Game.clickTile(g, 22);
  assert.equal(g.phase, 'actions', 'clicking the selection again clears it');
  Game.clickTile(g, 22);
  Game.clickTile(g, 23);
  assert.equal(g.phase, 'picker');
  assert.equal(g.picker.purpose, 'conquest');
  assert.equal(g.picker.value, g.picker.max, 'Enter right away moves all but one');
  Game.pickerConfirm(g, 5);
  assert.equal(g.troops[23], 5);
  assert.equal(g.phase, 'attackTo');
  assert.ok(Game.cancel(g));
  assert.equal(g.phase, 'actions');
});

test('quick play: fortify asks how many by click, Shift moves all but one', () => {
  const g = quickGame();
  give(g, 0, [11, 12, 13], 6);
  give(g, 1, [14], 1);
  toActions(g);
  assert.ok(Game.pressFortify(g));
  const had = g.troops[11];                    // 6 plus this turn's reinforcements
  Game.clickTile(g, 11);
  assert.equal(g.phase, 'fortifyTo');
  Game.clickTile(g, 13, { shift: true });
  assert.equal(g.troops[11], 1);
  assert.equal(g.troops[13], 6 + had - 1);
  assert.equal(g.phase, 'actions');
  Game.clickTile(g, 13);                       // after fortifying, a click picks a source to move from
  assert.equal(g.phase, 'fortifyTo');
  Game.clickTile(g, 12);
  assert.equal(g.phase, 'picker');
  assert.equal(g.picker.purpose, 'fortify');
});

test('quick play: Fortify and End Turn work while a source is selected', () => {
  const g = quickGame();
  give(g, 0, [11, 12], 6);
  give(g, 1, [13], 1);
  give(g, 2, [55], 1);
  toActions(g);
  Game.clickTile(g, 12);
  assert.equal(g.phase, 'attackTo');
  assert.ok(Game.pressFortify(g));
  assert.equal(g.phase, 'fortifyFrom');
  const h = quickGame();
  give(h, 0, [11, 12], 6);
  give(h, 1, [13], 1);
  give(h, 2, [55], 1);
  toActions(h);
  Game.clickTile(h, 12);
  assert.ok(Game.pressEndTurn(h));
});

test('starts are capped: realm and troop gaps stay within the map caps', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const g = Game.createGame({ seed: seed });
    const counts = g.states.map((x) => x.length);
    const troops = [0, 1, 2, 3].map((n) => Game.totalTroops(g, n));
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 4, 'realms, seed ' + seed);
    assert.ok(Math.max(...troops) - Math.min(...troops) <= 15, 'troops, seed ' + seed);
  }
  const m = MapGen.generate(5);
  const w = Game.createGame({ seed: 5, map: m });
  const wc = w.states.map((x) => x.length);
  assert.ok(Math.max(...wc) - Math.min(...wc) <= 3);
  // a free deal (huge caps) keeps the old start
  const free = Game.createGame({ seed: 54, map: FREE_GRID });
  assert.deepEqual([0, 1, 2, 3].map((n) => Game.totalTroops(free, n)), [51, 19, 44, 81]);
});

test('save and resume: the board, the turn and the phase come back on the same map', () => {
  const g = Game.createGame({ seed: 77, level: 'hard', quick: true });
  Game.beginGame(g);
  Game.clickTile(g, g.states[0][0], { shift: true });
  assert.equal(g.phase, 'actions');
  const s = JSON.parse(JSON.stringify(Game.saveState(g)));
  const h = Game.loadState(s, { diceSeed: 5 });
  assert.deepEqual(Array.from(h.owner), Array.from(g.owner));
  assert.deepEqual(h.troops, g.troops);
  assert.deepEqual(h.states, g.states);
  assert.deepEqual([h.phase, h.round, h.current, h.quick], ['actions', g.round, 0, true]);
  assert.ok(Game.pressEndTurn(h), 'the resumed game plays on');
  const m = MapGen.generate(9);
  const w = Game.createGame({ seed: 9, map: m, level: 'easy', quick: true });
  Game.beginGame(w);
  const ws = Game.saveState(w);
  assert.equal(Game.loadState(ws, { map: m }).states[0].length, w.states[0].length);
  assert.throws(() => Game.loadState(ws, {}), /another map/);
  const a = Game.createGame({ seed: 3, auto: true });
  assert.equal(Game.saveState(a), null, 'auto games are not saved');
});

test('huge fights use capped odds tables: fast, small, and the same odds at the same ratio', () => {
  const before = process.memoryUsage().heapUsed;
  const t0 = Date.now();
  const p = Bots.attackWinProbability(6000, 4000);
  assert.ok(p > 0.99);
  assert.equal(Bots.attackWinProbability(3000, 3000), Bots.attackWinProbability(200, 200));
  assert.ok(Math.abs(Bots.expectedSurvivingAttackers(4000, 400) - 20 * Bots.expectedSurvivingAttackers(200, 20)) < 1e-6);
  assert.ok(Date.now() - t0 < 2000, 'quick');
  assert.ok(process.memoryUsage().heapUsed - before < 50e6, 'small');
  // a bot turn on a board of giant stacks finishes
  const g = blankGame(8);
  give(g, 0, [11, 12, 13], 4000);
  give(g, 1, [21, 22, 23], 3500);
  give(g, 2, [55], 1);
  g.levels = ['expert2', 'hard', 'hard', 'hard'];
  assert.doesNotThrow(() => Bots.internals.botTurnAs(g, 0, 'expert2'));
});

test('pass and play: two people take turns, bots fill the rest, one person out does not end it', () => {
  const g = Game.createGame({ seed: 31, level: 'easy', quick: true, humans: [0, 1] });
  Game.beginGame(g);
  assert.equal(g.current, 0);
  assert.ok(Game.isHuman(g, 0) && Game.isHuman(g, 1) && !Game.isHuman(g, 2));
  while (g.phase === 'reinforce') Game.clickTile(g, g.states[0][0], { shift: true });
  assert.ok(Game.pressEndTurn(g));
  assert.equal(g.current, 1, 'Blue (a person) is next, no bot turns in between');
  assert.equal(g.phase, 'reinforce');
  assert.match(g.statusLines.join(' '), /Blue's turn/);
  // Blue clicks only work on Blue's realms
  const redTile = g.states[0][0], blueTile = g.states[1][0];
  const before = g.troops[redTile];
  Game.clickTile(g, redTile);
  assert.equal(g.troops[redTile], before);
  Game.clickTile(g, blueTile, { shift: true });
  assert.equal(g.phase, 'actions');
  // Red knocked out: the game goes on while Blue is still in
  for (const t of g.states[0]) { g.owner[t] = 2; g.states[2].push(t); }
  g.states[0] = [];
  Game.checkVictory(g);
  assert.equal(g.over, false);
  const s = Game.saveState(g);
  assert.deepEqual([s.humans, s.current], [[0, 1], 1]);
  assert.equal(Game.loadState(s).current, 1);
});

test('mixed opponents: real bot levels, never all the same, kept by save and resume', () => {
  let x = 7;
  const rand = () => { x = (x * 16807) % 2147483647; return x / 2147483647; };
  const seen = new Set();
  for (let i = 0; i < 500; i++) {
    const lv = Game.mixedLevels([0], rand);
    const bots = lv.slice(1);
    assert.ok(bots.every((l) => Game.BOT_LEVELS.includes(l)));
    assert.ok(new Set(bots).size > 1, 'three bots all ' + bots[0]);
    bots.forEach((l) => seen.add(l));
  }
  assert.equal(seen.size, 4);
  const one = Game.mixedLevels([0, 1, 2], rand);
  assert.ok(Game.BOT_LEVELS.includes(one[3]));
  const g = Game.createGame({ seed: 5, level: 'mixed', levels: ['medium', 'easy', 'expert', 'hard'] });
  Game.beginGame(g);
  const s = Game.saveState(g);
  assert.deepEqual([s.level, s.levels], ['mixed', ['medium', 'easy', 'expert', 'hard']]);
  assert.deepEqual(Game.loadState(s).levels, ['medium', 'easy', 'expert', 'hard']);
});

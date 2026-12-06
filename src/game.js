/* Nine Realms - game state and rules. No DOM access in this file.
 *
 * Classic script: attaches NineGame to window in a browser, and exports the
 * same object under Node (module.exports) so bots and tests can run headless.
 *
 * The rules run on a map object (g.map): tile ids, each tile's neighbours,
 * and continents. The classic board is GRID: tiles numbered row*10+col, rows
 * and columns 1..9, row 1 at the bottom. Any map with the same fields works
 * (see makeGridMap for the fields).
 * owner[t] is 0..3 (red, blue, orange, green), -1 for neutral space, -2 for
 * ids that are not on the board. states[n] is the ordered territory list of
 * nation n (order matters for bot tie-breaking, as in the original).
 */
(function (root) {
  'use strict';

  const NATIONS = ['red', 'blue', 'orange', 'green'];
  const NAMES = ['Red', 'Blue', 'Orange', 'Green'];
  const DIRS = [1, -1, 10, -10];
  const START_TROOPS = [1, 2, 2, 3, 3, 4, 4, 5];
  const SPACE = -1;
  const OFF = -2;

  const CONTINENT_NAMES = [
    ['Ashwood', 'Boreal Reach', 'Crestlands'],
    ['Dunmoor', 'Meridian', 'Eastgate'],
    ['Southfen', 'Stonevale', 'Thornwatch'],
  ];
  const CONTINENT_COLORS = {
    'Ashwood': 'purple', 'Boreal Reach': 'brown', 'Crestlands': 'gray',
    'Dunmoor': 'pink', 'Meridian': 'magenta', 'Eastgate': 'cyan',
    'Southfen': 'gold', 'Stonevale': 'navy', 'Thornwatch': 'maroon',
  };

  function isValidTerritory(t) {
    return t >= 11 && t <= 99 && t % 10 !== 0;
  }

  // ---- random numbers -----------------------------------------------------
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---- maps ---------------------------------------------------------------
  /* A map is { name, size, tiles, valid, sides, nbrs, continents, grid }:
   *   size        length of the owner/troops arrays (tile ids are 0..size-1)
   *   tiles       playable tile ids, in the order the start split walks them
   *   valid[t]    1 for a playable tile
   *   sides[t]    the tile's sides in a fixed order; a neighbour id, or -1
   *               for an open side (board edge, coast). Easy picks a random
   *               side; exposure counts sides not owned by the nation.
   *   nbrs[t]     the playable neighbours (sides without the -1s, same order)
   *   continents  [{ name, color, tiles, bonus, ... }]
   * Continent bonus = max(2, floor(border edges / 2)). */
  function finishMap(m) {
    m.nbrs = [];
    for (let t = 0; t < m.size; t++) m.nbrs.push(m.sides[t] ? m.sides[t].filter((x) => x >= 0) : []);
    for (const c of m.continents) {
      if (c.bonus !== undefined) continue;
      const set = new Set(c.tiles);
      let edges = 0;
      for (const t of c.tiles) for (const nb of m.nbrs[t]) if (!set.has(nb)) edges++;
      c.bonus = Math.max(2, Math.floor(edges / 2));
    }
    return m;
  }

  // The classic 9x9 board: neighbours in the order +1, -1, +10, -10.
  function makeGridMap() {
    const tiles = [];
    for (let i = 0; i < 91; i++) if (i % 10) tiles.push(i + 10);
    const valid = new Uint8Array(100);
    for (const t of tiles) valid[t] = 1;
    const sides = [];
    for (let t = 0; t < 100; t++) {
      sides.push(valid[t] ? DIRS.map((d) => (isValidTerritory(t + d) ? t + d : -1)) : null);
    }
    const continents = [];
    for (let rb = 0; rb < 3; rb++) {
      for (let cb = 0; cb < 3; cb++) {
        const ct = [];
        for (let r = rb * 3 + 1; r < rb * 3 + 4; r++) {
          for (let c = cb * 3 + 1; c < cb * 3 + 4; c++) ct.push(r * 10 + c);
        }
        const name = CONTINENT_NAMES[rb][cb];
        continents.push({ name: name, color: CONTINENT_COLORS[name], tiles: ct, rowBlock: rb, colBlock: cb });
      }
    }
    return finishMap({ name: 'classic', size: 100, tiles: tiles, valid: valid, sides: sides,
      continents: continents, grid: true });
  }
  const GRID = makeGridMap();
  const CONTINENTS = GRID.continents;
  const ALL_TILES = GRID.tiles;

  function ownedConnected(map, owner) {
    const tiles = map.tiles.filter((t) => owner[t] >= 0);
    if (!tiles.length) return false;
    const seen = new Set();
    const stack = [tiles[0]];
    while (stack.length) {
      const cur = stack.pop();
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const nb of map.nbrs[cur]) {
        if (owner[nb] >= 0 && !seen.has(nb)) stack.push(nb);
      }
    }
    return seen.size === tiles.length;
  }

  /* Mixed opponents: each bot seat gets a random level, never all the same
   * when there are two or more bots. People's seats get 'medium' as a filler. */
  const BOT_LEVELS = ['easy', 'medium', 'hard', 'expert'];
  function mixedLevels(humans, rand) {
    humans = humans || [0];
    rand = rand || Math.random;
    for (;;) {
      const lv = [0, 1, 2, 3].map((n) => humans.indexOf(n) >= 0 ? 'medium'
        : BOT_LEVELS[Math.floor(rand() * BOT_LEVELS.length)]);
      const bots = lv.filter((l, n) => humans.indexOf(n) < 0);
      if (bots.length < 2 || bots.some((l) => l !== bots[0])) return lv;
    }
  }

  /* opts: seed (number), level ('easy'|'medium'|'hard'|'expert'|'mixed'; mixed needs levels),
   *       auto (true: all four nations are bots), log (function),
   *       map (a map object; default GRID, the classic board). */
  function createGame(opts) {
    opts = opts || {};
    const seed = (opts.seed === undefined ? Math.floor(Math.random() * 4294967296) : opts.seed) >>> 0;
    const rng = mulberry32(seed);
    const map = opts.map || GRID;
    const g = {
      seed: seed,
      map: map,
      rng: rng,
      rand: function () { return rng(); },
      randInt: function (a, b) { return a + Math.floor(rng() * (b - a + 1)); },
      choice: function (arr) { return arr[Math.floor(rng() * arr.length)]; },
      log: opts.log || function () {},
      onEvent: opts.onEvent || null,
      events: [],            // last 30 structured events: { type, nation, ... }
      emit: function (ev) {
        this.events.push(ev);
        if (this.events.length > 30) this.events.shift();
        if (this.onEvent) this.onEvent(ev);
      },
      auto: !!opts.auto,
      quick: !!opts.quick,   // fewer clicks for the human (quickClick); the UI turns it on
      level: opts.auto ? 'expert' : (opts.level || 'medium'),
      levels: null,
      humans: (opts.humans || [0]).slice(),   // seats played by people (pass and play: several)
      owner: new Int8Array(map.size).fill(OFF),
      troops: new Array(map.size).fill(0),
      states: [[], [], [], []],
      current: 3,            // advanced to 0 (red) on the first step
      turnCount: 0,
      round: 0,              // 1 on red's first turn; +1 each time play passes the top of the order
      phase: 'start',        // start | reinforce | actions | attackFrom | attackTo |
                             // fortifyFrom | fortifyTo | picker | bots | over
      sel: null,             // selected source tile while choosing a target
      pool: 0,               // reinforcements the player still has to place
      attackLocked: false,   // player has pressed Fortify this turn
      picker: null,
      pendingConquest: null,
      over: false,
      result: null,          // { winner: nation index, text }
      statusLines: [],
    };
    g.levels = [g.level, g.level, g.level, g.level];
    if (opts.levels) g.levels = opts.levels.slice();

    // Deal: random owner and troops per tile, dealt again until every owned
    // tile is connected and the start is not too lopsided (startCaps).
    const caps = startCaps(map);
    for (let tries = 0; ; tries++) {
      g.states = [[], [], [], []];
      for (const t of map.tiles) {
        // classic: 1 in 5 tiles is neutral space; maps with noSpace (Wilds,
        // whose sea and peaks already block) split every realm among the four
        const chance = map.noSpace ? g.randInt(1, 4) : g.randInt(1, 5);
        if (chance <= 4) { g.owner[t] = chance - 1; g.states[chance - 1].push(t); } else g.owner[t] = SPACE;
      }
      if (!ownedConnected(map, g.owner)) continue;
      for (let n = 0; n < 4; n++) {
        for (const t of g.states[n]) g.troops[t] = g.choice(START_TROOPS);
      }
      if (tries >= 5000 || startFair(g, caps)) break;
    }
    return g;
  }

  /* How lopsided a start may be: most minus fewest realms, and most minus
   * fewest troops. About half the average gap of a free deal (Ethan,
   * 2026-12-03): classic board 4 realms / 15 troops (free deal averages
   * 8.4 / 27), Wilds 3 / 11 (7 / 22.5). A map can set its own startCaps. */
  function startCaps(map) {
    if (map.startCaps) return map.startCaps;
    return map.grid ? { realms: 4, troops: 15 } : { realms: 3, troops: 11 };
  }
  function startFair(g, caps) {
    const counts = g.states.map((s) => s.length);
    const troops = [0, 1, 2, 3].map((n) => totalTroops(g, n));
    return Math.max.apply(null, counts) - Math.min.apply(null, counts) <= caps.realms &&
      Math.max.apply(null, troops) - Math.min.apply(null, troops) <= caps.troops;
  }

  /* Fast copy for look-ahead search: only what the rules need, its own RNG
   * stream (seeded by `seed`), no events, no log, no status text. The copy is
   * an all-bot game (auto) so a human seat plays out like any other. */
  /* Save and resume a human game. saveState works on the human's turn
   * (reinforce or actions phase) and returns a plain object; loadState
   * rebuilds the game on the same map. The dice get a fresh random stream. */
  function saveState(g) {
    if (g.auto || g.over || !isHuman(g, g.current) || (g.phase !== 'reinforce' && g.phase !== 'actions')) return null;
    return {
      v: 1, seed: g.seed, level: g.level, levels: g.levels.slice(), quick: !!g.quick,
      humans: g.humans.slice(), current: g.current,
      owner: Array.from(g.owner), troops: g.troops.slice(), states: g.states.map((s) => s.slice()),
      turnCount: g.turnCount, round: g.round, pool: g.pool, attackLocked: g.attackLocked,
      phase: g.phase, events: g.events.slice(-30), statusLines: g.statusLines.slice(),
    };
  }

  function loadState(s, opts) {
    opts = opts || {};
    const g = createGame({ seed: s.seed, level: s.level, levels: s.levels, map: opts.map,
      quick: s.quick, log: opts.log, humans: s.humans || [0] });
    if (g.owner.length !== s.owner.length) throw new Error('saved game is for another map');
    for (let t = 0; t < s.owner.length; t++) { g.owner[t] = s.owner[t]; g.troops[t] = s.troops[t]; }
    g.states = s.states.map((x) => x.slice());
    Object.assign(g, { current: s.current || 0, turnCount: s.turnCount, round: s.round, pool: s.pool,
      attackLocked: s.attackLocked, phase: s.phase, events: s.events.slice(),
      statusLines: s.statusLines.slice(), sel: null, picker: null, pendingConquest: null, over: false });
    const rng = mulberry32((opts.diceSeed === undefined ? Math.floor(Math.random() * 4294967296) : opts.diceSeed) >>> 0);
    g.rng = rng;
    g.rand = function () { return rng(); };
    g.randInt = function (a, b) { return a + Math.floor(rng() * (b - a + 1)); };
    g.choice = function (arr) { return arr[Math.floor(rng() * arr.length)]; };
    return g;
  }

  function cloneGame(g, seed) {
    seed = seed >>> 0;
    const rng = mulberry32(seed);
    const c = {
      seed: seed,
      rng: rng,
      rand: function () { return rng(); },
      randInt: function (a, b) { return a + Math.floor(rng() * (b - a + 1)); },
      choice: function (arr) { return arr[Math.floor(rng() * arr.length)]; },
      log: noop, onEvent: null, events: [], emit: noop,
      quiet: true,
      auto: true,
      map: g.map,
      level: g.level, levels: g.levels,
      owner: g.owner.slice(),
      troops: g.troops.slice(),
      states: [g.states[0].slice(), g.states[1].slice(), g.states[2].slice(), g.states[3].slice()],
      current: g.current, turnCount: g.turnCount, round: g.round,
      phase: 'bots', sel: null, pool: 0, attackLocked: false, picker: null,
      pendingConquest: null, over: g.over, result: g.result, statusLines: [],
    };
    if (g.xSkips) c.xSkips = g.xSkips.slice();
    if (g.hSkips) c.hSkips = g.hSkips.slice();
    return c;
  }
  function noop() {}

  // ---- queries ------------------------------------------------------------
  function ownedContinents(g, n) {
    const out = [];
    for (const c of g.map.continents) {
      const needed = c.tiles.filter((t) => g.owner[t] !== SPACE);
      if (needed.length && needed.every((t) => g.owner[t] === n)) out.push(c);
    }
    return out;
  }

  function continentBonusFor(g, n) {
    let sum = 0;
    for (const c of ownedContinents(g, n)) sum += c.bonus;
    return sum;
  }

  function continentBonusMessage(g, n) {
    const owned = ownedContinents(g, n);
    if (!owned.length) return '';
    return ' [Continent bonus: ' + owned.map((c) => c.name + ' (+' + c.bonus + ')').join(', ') + ']';
  }

  function calculateReinforcements(g, n) {
    const total = 3 + Math.floor(g.states[n].length / 3) + continentBonusFor(g, n);
    return total < 3 ? 3 : total;
  }

  // Is seat n played by a person in this game?
  function isHuman(g, n) { return !g.auto && g.humans.indexOf(n) >= 0; }
  // An enemy tile for the nation whose turn it is.
  function isFoe(g, t) { return g.owner[t] >= 0 && g.owner[t] !== g.current; }

  // A tile's name for messages: the map's own name for it, or its number.
  function tileName(g, t) {
    return g.map.names ? g.map.names[t] : String(t);
  }

  function totalTroops(g, n) {
    let s = 0;
    for (const t of g.states[n]) s += g.troops[t];
    return s;
  }

  // Are a and b joined by a path through nation n's own tiles?
  function connected(g, n, a, b) {
    const seen = new Set();
    const stack = [a];
    while (stack.length) {
      const cur = stack.pop();
      if (cur === b) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const nb of g.map.nbrs[cur]) {
        if (g.owner[nb] === n && !seen.has(nb)) stack.push(nb);
      }
    }
    return false;
  }

  function adjacent(g, a, b) {
    return g.map.nbrs[a].indexOf(b) >= 0;
  }

  // Tiles the player could attack from the selected source.
  function attackTargets(g) {
    if (g.sel === null) return [];
    const out = [];
    for (const nb of g.map.nbrs[g.sel]) {
      if (isFoe(g, nb)) out.push(nb);
    }
    return out;
  }

  // ---- status text --------------------------------------------------------
  function setStatus(g, message, keepHistory) {
    if (g.quiet) return;
    if (keepHistory === undefined) keepHistory = true;
    g.log(message);
    if (keepHistory) {
      g.statusLines.push(message);
      if (g.statusLines.length > 3) g.statusLines = g.statusLines.slice(-3);
    } else {
      g.statusLines = [message];
    }
  }

  // ---- combat -------------------------------------------------------------
  /* Fight until the attacker is down to 1 troop or the defender has none.
   * Returns { ok:false } if the attack could not start, otherwise
   * { ok:true, conquered, attacking }. On a conquest the move-in is left
   * pending: call finishConquest(g, movedTroops) to complete it. */
  function fightBattle(g, from, to) {
    const a = g.owner[from], d = g.owner[to];
    if (a < 0 || d < 0 || a === d) { g.log('Invalid squares for attack!'); return { ok: false }; }
    let attacking = g.troops[from];
    let defending = g.troops[to];
    if (attacking <= 1) {
      g.log('Not enough troops to attack from ' + from);
      return { ok: false };
    }
    let attackLosses = 0, defendLosses = 0;
    while (attacking > 1 && defending > 0) {
      const aDice = Math.min(3, attacking - 1);
      const dDice = Math.min(2, defending);
      const aRolls = [], dRolls = [];
      for (let i = 0; i < aDice; i++) aRolls.push(g.randInt(1, 6));
      for (let i = 0; i < dDice; i++) dRolls.push(g.randInt(1, 6));
      aRolls.sort((x, y) => y - x);
      dRolls.sort((x, y) => y - x);
      let rA = 0, rD = 0;
      for (let i = 0; i < Math.min(aRolls.length, dRolls.length); i++) {
        if (aRolls[i] > dRolls[i]) rD++; else rA++;
      }
      attackLosses += rA; defendLosses += rD;
      attacking -= rA; defending -= rD;
    }
    g.troops[from] = attacking;
    g.troops[to] = Math.max(defending, 0);
    if (!g.quiet) {
      g.log(NAMES[a] + ' lost ' + attackLosses + ' troop(s)');
      g.log(NAMES[d] + ' lost ' + defendLosses + ' troop(s)');
      g.emit({ type: 'attack', nation: a, defender: d, from: from, to: to,
               lost: attackLosses, defLost: defendLosses, conquered: defending <= 0 });
    }
    if (defending <= 0) {
      if (!g.quiet) g.log(NAMES[a] + ' conquered ' + to + ' from ' + NAMES[d] + '!');
      g.pendingConquest = { from: from, to: to, attacker: a, defender: d, attacking: attacking };
      return { ok: true, conquered: true, attacking: attacking };
    }
    return { ok: true, conquered: false, attacking: attacking };
  }

  function finishConquest(g, moved) {
    const c = g.pendingConquest;
    g.pendingConquest = null;
    if (!c) return;
    g.owner[c.to] = c.attacker;
    g.states[c.attacker].push(c.to);
    g.troops[c.to] = moved;
    g.troops[c.from] = c.attacking - moved;
    const list = g.states[c.defender];
    list.splice(list.indexOf(c.to), 1);
    if (list.length === 0) {
      if (!g.quiet) {
        g.log(NAMES[c.defender] + ' player has been eliminated!');
        g.emit({ type: 'eliminate', nation: c.attacker, defender: c.defender });
      }
    }
    // the troops moving in (the move feed skips it; bot playback uses it)
    if (!g.quiet) g.emit({ type: 'movein', nation: c.attacker, from: c.from, to: c.to, amount: moved });
    checkVictory(g);
    if (!g.over && isHuman(g, g.current)) {
      if (g.quick) keepAttacking(g, c.from, c.to);
      else promptActions(g);
    }
  }

  // Quick play, after a battle: stay in attack mode from the conquered tile if
  // it can attack again, else from the source, else back to the action menu.
  function keepAttacking(g, from, to) {
    const next = [to, from].find((t) => t !== undefined && g.owner[t] === g.current && g.troops[t] > 1 &&
      g.map.nbrs[t].some((nb) => isFoe(g, nb)));
    if (next === undefined) { promptActions(g); return; }
    g.sel = next;
    g.phase = 'attackTo';
    g.picker = null;
    setStatus(g, 'Attacking from ' + tileName(g, next) + ': click an enemy next to it, or another of your territories.');
  }

  function checkVictory(g) {
    if (g.over) return;
    const active = [];
    for (let n = 0; n < 4; n++) if (g.states[n].length > 0) active.push(n);
    if (!g.auto && g.humans.every((h) => g.states[h].length === 0)) {
      gameOver(g, null, g.humans.length > 1 ? 'GAME OVER - every player is out.' : 'GAME OVER - you were eliminated.');
      return;
    }
    if (active.length === 1) {
      const w = active[0];
      let text;
      if (g.auto) text = NAMES[w] + ' wins the auto game.';
      else if (isHuman(g, w)) text = g.humans.length > 1 ? NAMES[w] + ' WINS! ' + NAMES[w] + ' conquered the map.' : 'YOU WIN! Red conquered the map.';
      else text = 'GAME OVER - ' + NAMES[w] + ' won.';
      gameOver(g, w, text);
    }
  }

  function gameOver(g, winner, text) {
    g.over = true;
    g.phase = 'over';
    g.picker = null;
    g.sel = null;
    g.result = { winner: winner, text: text };
    setStatus(g, text, false);
  }

  // ---- turns --------------------------------------------------------------
  let botRunner = null;
  function setBotRunner(fn) { botRunner = fn; }

  function advanceTurn(g) {
    const prev = g.current;
    do {
      g.current = (g.current + 1) % 4;
    } while (g.states[g.current].length === 0);
    if (g.current <= prev) g.round++;      // wrapped past the last nation still in
    g.turnCount++;
  }

  // Advance to the next nation and play it if it is a bot. Returns true when
  // control now belongs to the human player (or the game is over).
  function stepTurn(g) {
    if (g.over) return true;
    advanceTurn(g);
    if (isHuman(g, g.current)) {
      startPlayerTurn(g);
      return true;
    }
    if (g.auto) setStatus(g, NAMES[g.current] + ' (bot) is taking its turn.', false);
    if (!botRunner) throw new Error('No bot runner registered (load bots.js)');
    botRunner(g, g.current);
    return false;
  }

  function runUntilPlayer(g) {
    while (!g.over) {
      if (stepTurn(g)) return;
    }
  }

  function printContinentKey(g) {
    g.log('');
    if (!g.map.grid) {
      g.log('Continent bonuses (own every non-space territory in it):');
      for (const c of g.map.continents) g.log('  ' + (c.name + '              ').slice(0, 14) + ' +' + c.bonus);
      return;
    }
    g.log('Continent bonuses (own every non-space territory in a 3x3 block):');
    for (let rb = 2; rb >= 0; rb--) {
      for (let cb = 0; cb < 3; cb++) {
        const c = g.map.continents[rb * 3 + cb];
        const lo = Math.min.apply(null, c.tiles), hi = Math.max.apply(null, c.tiles);
        g.log('  ' + (c.name + '              ').slice(0, 14) + ' +' + c.bonus +
          '  (rows ' + Math.floor(lo / 10) + '-' + Math.floor(hi / 10) +
          ', cols ' + (lo % 10) + '-' + (hi % 10) + ')');
      }
    }
  }

  function beginGame(g) {
    if (g.auto) setStatus(g, 'Auto mode: red, blue, orange and green are all bots.', false);
    else setStatus(g, 'You lead the red nation - conquer everyone else!', false);
    printContinentKey(g);
    if (g.auto) g.phase = 'bots';
    else runUntilPlayer(g);
  }

  // Headless helper: play a whole all-bot game. Returns the winner index, or
  // -1 if maxTurns ran out first.
  function playToEnd(g, maxTurns) {
    maxTurns = maxTurns || 5000;
    while (!g.over && g.turnCount < maxTurns) stepTurn(g);
    return g.over ? g.result.winner : -1;
  }

  // ---- player flow --------------------------------------------------------
  function startPlayerTurn(g) {
    g.pool = calculateReinforcements(g, g.current);
    g.attackLocked = false;
    setStatus(g, (g.humans.length > 1 ? NAMES[g.current] + "'s turn. " : 'Your turn. ') + g.pool +
      ' reinforcements have arrived' + continentBonusMessage(g, g.current) + '.', false);
    promptReinforce(g);
  }

  function promptReinforce(g) {
    g.phase = 'reinforce';
    g.sel = null;
    g.picker = null;
    setStatus(g, g.pool + ' reinforcement(s) left - ' + (g.quick
      ? 'click a territory to add 1 (Shift-click: all).' : 'click a territory to place some.'));
  }

  function promptActions(g) {
    g.phase = 'actions';
    g.sel = null;
    g.picker = null;
    if (g.quick && !g.attackLocked) {
      setStatus(g, 'Click your territory, then an enemy next to it to attack.  f = fortify, e = end turn.');
    } else if (g.quick) {
      setStatus(g, 'Click a territory to move troops from, or end your turn (e).');
    } else {
      setStatus(g, 'Choose an action below  (a = attack, f = fortify, e = end turn).');
    }
  }

  function canAttack(g) { return g.phase === 'actions' && !g.attackLocked; }

  function pressAttack(g) {
    if (!canAttack(g)) return false;
    g.phase = 'attackFrom';
    setStatus(g, 'Click which territory you want to attack with.');
    return true;
  }

  // Quick play keeps the action buttons live while a source is selected.
  function leaveQuickAttack(g) {
    if (g.quick && g.phase === 'attackTo') { g.sel = null; g.phase = 'actions'; }
  }

  function pressFortify(g) {
    leaveQuickAttack(g);
    if (g.phase !== 'actions') return false;
    g.attackLocked = true;           // no attacking after fortifying, even if cancelled
    g.phase = 'fortifyFrom';
    setStatus(g, 'Click the territory you want to move troops FROM.');
    return true;
  }

  function pressEndTurn(g) {
    leaveQuickAttack(g);
    if (g.phase !== 'actions') return false;
    g.phase = 'bots';
    g.sel = null;
    runUntilPlayer(g);
    return true;
  }

  /* mods.shift: in quick play, Shift-click means "all": all reinforcements
   * on the tile, all but one troop moving in after a conquest or fortifying
   * (a plain click asks how many). */
  function clickTile(g, t, mods) {
    if (g.over || !(t >= 0 && t < g.map.size && g.map.valid[t])) return;
    if (g.quick && quickClick(g, t, !!(mods && mods.shift))) return;
    const mine = g.owner[t] === g.current;
    switch (g.phase) {
      case 'reinforce':
        if (mine) {
          if (g.pool > 1) {
            openPicker(g, {
              purpose: 'reinforce', tile: t, min: 1, max: g.pool, def: g.pool,
              prompt: 'How many of your ' + g.pool + ' reinforcements go to ' + tileName(g, t) + '?',
            });
          } else {
            finishReinforce(g, t, 1);
          }
        } else {
          setStatus(g, "You can't place troops there.");
          promptReinforce(g);
        }
        break;
      case 'attackFrom':
        if (mine) {
          if (g.troops[t] > 1) {
            g.sel = t;
            g.phase = 'attackTo';
            setStatus(g, 'Now click the territory you want to attack.');
          } else {
            setStatus(g, 'That territory only has 1 troop.');
            promptActions(g);
          }
        } else {
          setStatus(g, "That's not your territory.");
          promptActions(g);
        }
        break;
      case 'attackTo': {
        const from = g.sel;
        if (!adjacent(g, from, t)) {
          setStatus(g, 'You can only attack adjacent territories.');
          promptActions(g);
        } else if (isFoe(g, t)) {
          playerAttack(g, from, t);
        } else {
          setStatus(g, "You can't attack there.");
          promptActions(g);
        }
        break;
      }
      case 'fortifyFrom':
        if (mine && g.troops[t] > 1) {
          g.sel = t;
          g.phase = 'fortifyTo';
          setStatus(g, 'Click the territory you want to move troops TO.');
        } else if (mine) {
          setStatus(g, 'You need more than 1 troop to move from here.');
        } else {
          setStatus(g, "That's not your territory.");
        }
        break;
      case 'fortifyTo': {
        const from = g.sel;
        if (!mine || t === from) {
          setStatus(g, 'Pick a different territory of yours to move to.');
        } else if (!connected(g, g.current, from, t)) {
          setStatus(g, 'Those territories are not connected.');
        } else {
          const maxMove = g.troops[from] - 1;
          if (maxMove < 1) {
            setStatus(g, "You can't move any troops.");
          } else if (maxMove > 1) {
            openPicker(g, {
              purpose: 'fortify', from: from, to: t, min: 1, max: maxMove, def: maxMove,
              prompt: 'How many troops move ' + tileName(g, from) + ' -> ' + tileName(g, t) + '?',
            });
          } else {
            finishFortify(g, from, t, 1);
          }
        }
        break;
      }
      default:
        break;
    }
  }

  function playerAttack(g, from, to, allIn) {
    const res = fightBattle(g, from, to);
    if (!res.ok) { promptActions(g); return; }
    if (res.conquered) {
      const maxMove = res.attacking > 1 ? res.attacking - 1 : 1;
      if (maxMove > 1 && !(g.quick && allIn)) {
        openPicker(g, {
          purpose: 'conquest', min: 1, max: maxMove, def: maxMove,
          prompt: 'How many troops move into ' + tileName(g, to) + '?',
        });
      } else {
        finishConquest(g, maxMove);      // Shift-click in quick play: all but one move in
      }
      return;
    }
    checkVictory(g);
    if (!g.over) {
      if (g.quick) {
        setStatus(g, 'The attack on ' + tileName(g, to) + ' failed.');
        keepAttacking(g, from);
      } else promptActions(g);
    }
  }

  /* Quick play: fewer clicks. Returns true when it handled the click.
   *   reinforce   click = 1 troop, Shift-click = all left
   *   actions     click your territory to attack from it (or, after
   *               fortifying has started, to move troops from it)
   *   attackTo    click an enemy next to it to attack; click another of
   *               your territories to switch; mistakes keep the selection
   *   fortifyTo   click = choose how many, Shift-click = move all but one
   * After a won attack a plain click asks how many move in; Shift moves all. */
  function quickClick(g, t, shift) {
    const mine = g.owner[t] === g.current;
    switch (g.phase) {
      case 'reinforce':
        if (!mine) { setStatus(g, "You can't place troops there."); return true; }
        finishReinforce(g, t, shift ? g.pool : 1);
        return true;
      case 'actions': case 'attackFrom': case 'fortifyFrom':
        if (!mine) { setStatus(g, 'Click one of your own territories first.'); return true; }
        if (g.troops[t] <= 1) { setStatus(g, tileName(g, t) + ' only has 1 troop.'); return true; }
        if (g.attackLocked || g.phase === 'fortifyFrom') {
          g.attackLocked = true;
          g.sel = t;
          g.phase = 'fortifyTo';
          setStatus(g, 'Moving from ' + tileName(g, t) + ': click a connected territory of yours (Shift: move all).');
        } else {
          g.sel = t;
          g.phase = 'attackTo';
          setStatus(g, 'Attacking from ' + tileName(g, t) + ': click an enemy next to it, or another of your territories.');
        }
        return true;
      case 'attackTo':
        if (mine) {
          if (t === g.sel) { promptActions(g); return true; }          // click again: deselect
          if (g.troops[t] <= 1) { setStatus(g, tileName(g, t) + ' only has 1 troop.'); return true; }
          g.sel = t;
          setStatus(g, 'Attacking from ' + tileName(g, t) + ': click an enemy next to it, or another of your territories.');
          return true;
        }
        if (!isFoe(g, t) || !adjacent(g, g.sel, t)) {
          setStatus(g, 'Pick an enemy next to ' + tileName(g, g.sel) + '.');
          return true;
        }
        playerAttack(g, g.sel, t, shift);
        return true;
      case 'fortifyTo': {
        const from = g.sel;
        if (!mine || t === from || !connected(g, g.current, from, t)) return false;   // normal messages
        const maxMove = g.troops[from] - 1;
        if (maxMove > 1 && !shift) return false;                             // normal picker
        finishFortify(g, from, t, maxMove);
        return true;
      }
      default:
        return false;
    }
  }

  function finishReinforce(g, tile, amount) {
    amount = Math.max(1, Math.min(amount, g.pool));
    g.troops[tile] += amount;
    g.pool -= amount;
    g.emit({ type: 'place', nation: g.current, tile: tile, amount: amount });
    setStatus(g, 'Placed ' + amount + ' troop(s) on ' + tileName(g, tile) + '.');
    if (g.pool <= 0) promptActions(g); else promptReinforce(g);
  }

  function finishFortify(g, from, to, amount) {
    g.troops[from] -= amount;
    g.troops[to] += amount;
    g.emit({ type: 'move', nation: g.current, from: from, to: to, amount: amount });
    setStatus(g, 'Moved ' + amount + ' troop(s) from ' + tileName(g, from) + ' to ' + tileName(g, to) + '.');
    promptActions(g);
  }

  // ---- number picker ------------------------------------------------------
  function clampPicker(p, v) { return Math.max(p.min, Math.min(v, p.max)); }

  function openPicker(g, spec) {
    g.picker = {
      purpose: spec.purpose, prompt: spec.prompt, min: spec.min, max: spec.max,
      value: Math.max(spec.min, Math.min(spec.def, spec.max)), typed: '',
      tile: spec.tile, from: spec.from, to: spec.to,
    };
    g.phase = 'picker';
    pickerStatus(g);
  }

  function pickerStatus(g) {
    setStatus(g, g.picker.prompt + ' - click, or type a number and press Enter.', false);
  }

  function pickerDigit(g, digit) {
    const p = g.picker;
    if (!p) return;
    if (p.typed.length < 4) p.typed = (p.typed + digit).replace(/^0+/, '');
    pickerStatus(g);
  }

  function pickerBackspace(g) {
    const p = g.picker;
    if (!p) return;
    p.typed = p.typed.slice(0, -1);
    pickerStatus(g);
  }

  function pickerClearTyped(g) {
    const p = g.picker;
    if (!p) return;
    p.typed = '';
    pickerStatus(g);
  }

  function pickerStep(g, delta) {
    const p = g.picker;
    if (!p) return;
    const base = p.typed ? parseInt(p.typed, 10) : p.value;
    p.typed = '';
    p.value = clampPicker(p, base + delta);
    pickerStatus(g);
  }

  function pickerSubmit(g) {
    const p = g.picker;
    if (!p) return;
    let value;
    if (p.typed) {
      value = parseInt(p.typed, 10);
      if (value < p.min || value > p.max) {
        p.typed = '';
        setStatus(g, 'Enter a number from ' + p.min + ' to ' + p.max + '.', false);
        return;
      }
    } else {
      value = p.value;
    }
    pickerConfirm(g, value);
  }

  function pickerConfirm(g, amount) {
    const p = g.picker;
    if (!p) return;
    amount = clampPicker(p, amount);
    g.picker = null;
    if (p.purpose === 'conquest') finishConquest(g, amount);
    else if (p.purpose === 'fortify') finishFortify(g, p.from, p.to, amount);
    else if (p.purpose === 'reinforce') finishReinforce(g, p.tile, amount);
  }

  // ---- cancel / escape ----------------------------------------------------
  function canCancel(g) {
    if (g.over) return false;
    if (g.phase === 'picker') return g.picker.purpose !== 'conquest';
    return g.phase === 'attackFrom' || g.phase === 'attackTo' ||
      g.phase === 'fortifyFrom' || g.phase === 'fortifyTo';
  }

  // Go back one step. Attack/fortify target -> source -> action buttons;
  // reinforce picker -> choose another tile; fortify picker -> fortify target.
  function cancel(g) {
    if (!canCancel(g)) return false;
    switch (g.phase) {
      case 'attackFrom': case 'fortifyFrom':
        promptActions(g);
        break;
      case 'attackTo':
        if (g.quick) { promptActions(g); break; }
        g.sel = null; g.phase = 'attackFrom';
        setStatus(g, 'Click which territory you want to attack with.');
        break;
      case 'fortifyTo':
        g.sel = null; g.phase = 'fortifyFrom';
        setStatus(g, 'Click the territory you want to move troops FROM.');
        break;
      case 'picker': {
        const p = g.picker;
        g.picker = null;
        if (p.purpose === 'reinforce') {
          promptReinforce(g);
        } else {                       // fortify
          g.phase = 'fortifyTo';
          g.sel = p.from;
          setStatus(g, 'Click the territory you want to move troops TO.');
        }
        break;
      }
      default: break;
    }
    return true;
  }

  // Escape: in a picker, clear typed digits first, then cancel.
  function escapeKey(g) {
    if (g.phase === 'picker' && g.picker.typed) { pickerClearTyped(g); return true; }
    return cancel(g);
  }

  const NineGame = {
    NATIONS: NATIONS, NAMES: NAMES, DIRS: DIRS, CONTINENTS: CONTINENTS,
    ALL_TILES: ALL_TILES, SPACE: SPACE, tileName: tileName, isHuman: isHuman,
    BOT_LEVELS: BOT_LEVELS, mixedLevels: mixedLevels, GRID: GRID, makeGridMap: makeGridMap, finishMap: finishMap,
    isValidTerritory: isValidTerritory, mulberry32: mulberry32,
    createGame: createGame, cloneGame: cloneGame, beginGame: beginGame,
    saveState: saveState, loadState: loadState,
    ownedContinents: ownedContinents, continentBonusFor: continentBonusFor,
    continentBonusMessage: continentBonusMessage,
    calculateReinforcements: calculateReinforcements, totalTroops: totalTroops,
    connected: connected, adjacent: adjacent, attackTargets: attackTargets,
    setStatus: setStatus, fightBattle: fightBattle, finishConquest: finishConquest,
    checkVictory: checkVictory, setBotRunner: setBotRunner,
    stepTurn: stepTurn, runUntilPlayer: runUntilPlayer, playToEnd: playToEnd,
    startPlayerTurn: startPlayerTurn, canAttack: canAttack,
    pressAttack: pressAttack, pressFortify: pressFortify, pressEndTurn: pressEndTurn,
    clickTile: clickTile,
    pickerDigit: pickerDigit, pickerBackspace: pickerBackspace,
    pickerClearTyped: pickerClearTyped, pickerStep: pickerStep,
    pickerSubmit: pickerSubmit, pickerConfirm: pickerConfirm,
    canCancel: canCancel, cancel: cancel, escapeKey: escapeKey,
  };

  if (typeof window !== 'undefined') root.NineGame = NineGame;
  if (typeof module !== 'undefined' && module.exports) module.exports = NineGame;
})(typeof window !== 'undefined' ? window : globalThis);

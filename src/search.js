'use strict';
/* Monte Carlo plan search for the Expert bot. Classic script (attaches
 * NineSearch to window, or exports under Node); load it after bots.js.
 *
 * Each Expert turn it builds several whole-turn plans (where to put the
 * reinforcements x how to attack), plays each one on a copy of the game, then
 * plays the copy forward a few turns with the cheap rollout policy, many times
 * with random dice. The plan with the best average end position is played in
 * the real game. The k-th rollout of every plan uses the same dice seed
 * (common random numbers) so plans are compared on equal luck.
 *
 * Bots stay colour-blind: nothing here knows which seat is the human.
 */
(function (root) {
  const Game = (typeof module !== 'undefined' && module.exports)
    ? require('./game.js') : root.NineGame;
  const Bots = (typeof module !== 'undefined' && module.exports)
    ? require('./bots.js') : root.NineBots;
  const I = Bots.internals;

  const SEARCH_OPTS = {
    plans: 12,        // candidate plans per turn
    rollouts: 8,      // dice seeds per plan
    depth: 8,         // further turns played after the plan own turn (4 = one round)
    timeMs: (typeof window !== 'undefined') ? 300 : 0,   // 0 = fixed counts only
    halve: true,      // drop the worse half of plans after a few rollouts
    halveAfter: 4,
    margin: 0,        // a challenger must beat the expert2 plan by this much
    wElim: 0.08,      // per enemy eliminated during the look-ahead
    wCont: 0.01,      // per continent bonus point held
    winValue: 2.0, deadValue: -1.0,
    wLeader: 1.0,     // bench level 'leader' only: minus this x the strongest rival's share
    // position scoring switches (all off = the scoring the Expert shipped with)
    incomeK: 3,       // strength = troops + incomeK x income per turn
    wDanger: 0,       // minus: share of own troops on tiles an enemy next door would likely take
    wProg: 0,         // plus: progress toward continents not yet held, weighted by bonus
    rollOthers: 'rollout',  // bot the look-ahead plays the OTHER nations with
                            // ('rollout' cheap, or 'hard' / 'expert2'; never 'expert')
  };

  const now = (typeof performance !== 'undefined' && performance.now)
    ? () => performance.now() : () => Date.now();

  // ---- evaluation ---------------------------------------------------------
  function strengths(g) {
    const S = [0, 0, 0, 0];
    let total = 0;
    for (let m = 0; m < 4; m++) {
      if (!g.states[m].length) continue;
      S[m] = Game.totalTroops(g, m) + SEARCH_OPTS.incomeK * Game.calculateReinforcements(g, m);
      total += S[m];
    }
    return { S: S, total: total };
  }

  // Troops at risk: for each own tile, the best odds an enemy neighbour has
  // of taking it, times the troops on it; as a share of all own troops.
  function danger(g, n) {
    let risk = 0, total = 0;
    for (const t of g.states[n]) {
      total += g.troops[t];
      let p = 0;
      for (const nb of g.map.nbrs[t]) {
        const o = g.owner[nb];
        if (o >= 0 && o !== n && g.troops[nb] > 1) p = Math.max(p, Bots.attackWinProbability(g.troops[nb], g.troops[t]));
      }
      risk += p * g.troops[t];
    }
    return total ? risk / total : 0;
  }

  // Continents not yet held: (share held)^2 x bonus, over all bonuses.
  function progress(g, n) {
    let sum = 0, all = 0;
    for (const c of g.map.continents) {
      all += c.bonus;
      let need = 0, have = 0;
      for (const t of c.tiles) {
        if (g.owner[t] === Game.SPACE) continue;
        need++;
        if (g.owner[t] === n) have++;
      }
      if (need && have < need) sum += (have / need) * (have / need) * c.bonus;
    }
    return all ? sum / all : 0;
  }

  function evaluate(g, n, deadBefore, wLeader) {
    if (!g.states[n].length) return SEARCH_OPTS.deadValue;
    let alive = 0;
    for (let m = 0; m < 4; m++) if (g.states[m].length) alive++;
    if (alive === 1) return SEARCH_OPTS.winValue;
    const st = strengths(g);
    let v = st.S[n] / st.total;
    v += SEARCH_OPTS.wElim * ((4 - alive) - deadBefore);
    v += SEARCH_OPTS.wCont * Game.continentBonusFor(g, n);
    if (SEARCH_OPTS.wDanger) v -= SEARCH_OPTS.wDanger * danger(g, n);
    if (SEARCH_OPTS.wProg) v += SEARCH_OPTS.wProg * progress(g, n);
    if (wLeader) {
      let top = 0;
      for (let m = 0; m < 4; m++) if (m !== n) top = Math.max(top, st.S[m] / st.total);
      v -= wLeader * top;
    }
    return v;
  }

  // ---- plans --------------------------------------------------------------
  // Same candidate ranking the one-pass Expert uses; element 0 is its choice.
  function rankedSquares(g, n, pool, ctx) {
    const cands = [];
    for (const t of g.states[n]) {
      const adj = I.totalEnemyTroopsAdjacent(g, t, n);
      if (adj > 0) cands.push({ gap: adj - g.troops[t], t: t });
    }
    if (!cands.length) return null;
    cands.sort((a, b) => (b.gap - a.gap) || (b.t - a.t));
    const out = [];
    for (const c of cands.slice(0, 6)) {
      const t = c.t;
      g.troops[t] += pool;
      let value = 0.0;
      for (const sq of I.enemyNeighbors(g, t, n)) {
        const s = I.scoreExpertAttack(g, n, t, sq, ctx);
        if (s !== null) value = Math.max(value, s);
      }
      value += 0.1 * Math.min(g.troops[t], I.totalEnemyTroopsAdjacent(g, t, n));
      g.troops[t] -= pool;
      out.push({ t: t, value: value });
    }
    // stable: ties keep candidate order, so out[0] is exactly the Expert choice
    const idx = out.map((o, i) => i);
    idx.sort((a, b) => (out[b].value - out[a].value) || (a - b));
    return idx.map((i) => out[i].t);
  }

  function buildPlans(g, n, max) {
    const pool = Game.calculateReinforcements(g, n);
    const ctx = I.makeTable(g, n);
    const ranked = rankedSquares(g, n, pool, ctx);
    if (!ranked) return null;

    // placements
    const places = [];
    const seen = new Set();
    const addPlace = (list) => {
      const key = list.map((p) => p[0] + ':' + p[1]).join(',');
      if (!seen.has(key)) { seen.add(key); places.push(list); }
    };
    addPlace([[ranked[0], pool]]);
    if (ranked.length > 1) addPlace([[ranked[1], pool]]);
    // biggest frontier stack
    let big = -1;
    for (const t of g.states[n]) {
      if (I.totalEnemyTroopsAdjacent(g, t, n) > 0 && (big < 0 || g.troops[t] > g.troops[big])) big = t;
    }
    if (big >= 0) addPlace([[big, pool]]);
    // tile next to the best continent opportunity
    let bestE = -1, bestV = 0;
    for (const t of g.states[n]) {
      for (const e of g.map.nbrs[t]) {
        if (!I.isEnemyTile(g, n, e)) continue;
        const v = I.continentValueOfTaking(g, n, e);
        if (v > bestV) { bestV = v; bestE = e; }
      }
    }
    if (bestE >= 0) {
      let from = -1;
      for (const t of g.map.nbrs[bestE]) {
        if (g.owner[t] === n && (from < 0 || g.troops[t] > g.troops[from])) from = t;
      }
      if (from >= 0) addPlace([[from, pool]]);
    }
    if (ranked.length > 2) addPlace([[ranked[2], pool]]);
    if (ranked.length > 1 && pool >= 2) {
      const h = Math.floor(pool / 2);
      addPlace([[ranked[0], pool - h], [ranked[1], h]]);
    }

    // policies
    const policies = [{ kind: 'greedy' }];
    const S = ctx.S;
    const nbrs = [];
    for (let m = 0; m < 4; m++) {
      if (m === n || !g.states[m].length) continue;
      let touch = false;
      for (const t of g.states[n]) {
        for (const nb of g.map.nbrs[t]) if (g.owner[nb] === m) touch = true;
        if (touch) break;
      }
      if (touch) nbrs.push(m);
    }
    nbrs.sort((a, b) => S[a] - S[b]);
    if (nbrs.length) policies.push({ kind: 'nation', nation: nbrs[0] });
    if (bestE >= 0) {
      for (const c of g.map.continents) {
        if (c.tiles.indexOf(bestE) >= 0) { policies.push({ kind: 'continent', tiles: c.tiles }); break; }
      }
    }
    if (nbrs.length > 1) policies.push({ kind: 'nation', nation: nbrs[nbrs.length - 1] });
    policies.push({ kind: 'hold' });

    const all = [];
    places.forEach((pl, i) => policies.forEach((po, j) => all.push({ place: pl, policy: po, pri: i + j })));
    all.sort((a, b) => a.pri - b.pri);          // stable: all[0] = expert2's plan
    return all.slice(0, max);
  }

  // Play a plan's turn for nation n on any game (real or copy).
  function applyPlan(g, n, plan) {
    for (const p of plan.place) {
      g.troops[p[0]] += p[1];
      g.emit({ type: 'place', nation: n, tile: p[0], amount: p[1] });
    }
    const po = plan.policy;
    if (po.kind === 'greedy') I.attackExpert(g, n);
    else if (po.kind === 'nation') I.attackExpert(g, n, (e) => g.owner[e] === po.nation);
    else if (po.kind === 'continent') I.attackExpert(g, n, (e) => po.tiles.indexOf(e) >= 0);
    if (g.over) return;
    I.fortifyExpert(g, n);
  }

  const ROLL_LEVELS = ['rollout', 'rollout', 'rollout', 'rollout'];

  function rollout(g, n, plan, seed, deadBefore, depth, wLeader) {
    const c = Game.cloneGame(g, seed);
    if (SEARCH_OPTS.rollOthers === 'rollout') c.levels = ROLL_LEVELS;
    else {
      const other = SEARCH_OPTS.rollOthers === 'expert' ? 'expert2' : SEARCH_OPTS.rollOthers;
      c.levels = [0, 1, 2, 3].map((m) => (m === n ? 'rollout' : other));
    }
    applyPlan(c, n, plan);
    for (let i = 0; i < depth && !c.over; i++) {
      do { c.current = (c.current + 1) % 4; } while (c.states[c.current].length === 0);
      c.turnCount++;
      Bots.botTurn(c, c.current);
    }
    return evaluate(c, n, deadBefore, wLeader);
  }

  const stats = { turns: 0, ms: 0, maxMs: 0, rollouts: 0 };

  function searchTurn(g, n) {
    const O = SEARCH_OPTS;
    const t0 = now();
    const plans = buildPlans(g, n, O.plans);
    if (!plans) { Bots.internals.botTurnAs(g, n, 'expert2'); return; }
    let best = plans[0];
    const wLeader = g.levels[n] === 'leader' ? O.wLeader : 0;
    if (plans.length > 1) {
      const base = Math.floor(g.rng() * 4294967296) >>> 0;
      let deadBefore = 0;
      for (let m = 0; m < 4; m++) if (!g.states[m].length) deadBefore++;
      const sum = plans.map(() => 0), cnt = plans.map(() => 0);
      let alive = plans.map((p, i) => i);
      const deadline = O.timeMs > 0 ? t0 + O.timeMs : 0;
      for (let k = 0; k < O.rollouts; k++) {
        const seed = (base + Math.imul(k + 1, 0x9E3779B1)) >>> 0;
        for (const i of alive) {
          sum[i] += rollout(g, n, plans[i], seed, deadBefore, O.depth, wLeader);
          cnt[i]++;
          stats.rollouts++;
        }
        if (O.halve && k + 1 === O.halveAfter && alive.length > 2) {
          alive.sort((a, b) => (sum[b] / cnt[b]) - (sum[a] / cnt[a]) || a - b);
          alive = alive.slice(0, Math.ceil(alive.length / 2));
          if (alive.indexOf(0) < 0) alive.push(0);
        }
        if (deadline && k >= 2 && now() > deadline) break;
      }
      let bi = 0, bv = sum[0] / cnt[0] + O.margin;
      for (const i of alive) {
        if (i === 0) continue;
        const v = sum[i] / cnt[i];
        if (v > bv) { bv = v; bi = i; }
      }
      best = plans[bi];
    }
    applyPlan(g, n, best);
    const dt = now() - t0;
    stats.turns++; stats.ms += dt; if (dt > stats.maxMs) stats.maxMs = dt;
  }

  Bots.searchHook = searchTurn;

  const NineSearch = {
    SEARCH_OPTS: SEARCH_OPTS, searchTurn: searchTurn, buildPlans: buildPlans,
    applyPlan: applyPlan, rollout: rollout, evaluate: evaluate, stats: stats,
  };
  if (typeof window !== 'undefined') root.NineSearch = NineSearch;
  if (typeof module !== 'undefined' && module.exports) module.exports = NineSearch;
})(typeof window !== 'undefined' ? window : globalThis);

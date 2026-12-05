/* Nine Realms - bots: dice odds solver, the four bot levels, bot fortify.
 * No DOM access. Classic script; attaches NineBots to window, or exports under
 * Node (where it loads game.js itself).
 *
 * Numerically a straight port of the original bot code: same thresholds,
 * weights and tie-breaking order. Territory lists keep their original order
 * (g.states[n]), and troop counts are read by tile id (g.troops[t]).
 */
(function (root) {
  'use strict';

  const Game = (typeof module !== 'undefined' && module.exports)
    ? require('./game.js') : root.NineGame;
  const NAMES = Game.NAMES;
  const SPACE = Game.SPACE;

  // Python round(): halves go to the even neighbour.
  function pyRound(x) {
    const f = Math.floor(x);
    const diff = x - f;
    if (diff < 0.5) return f;
    if (diff > 0.5) return f + 1;
    return f % 2 === 0 ? f : f + 1;
  }

  // First maximum wins ties, like Python's max(key=...).
  function argmax(list, key) {
    let best = null, bestKey = null;
    for (const item of list) {
      const k = key(item);
      if (best === null || k > bestKey) { best = item; bestKey = k; }
    }
    return best;
  }

  // ---- exact dice odds ----------------------------------------------------
  const outcomeCache = new Map();

  /* Distribution of one combat round as an array of [attackerLosses,
   * defenderLosses, probability], in first-seen order. 3 vs 2 gives
   * 2890/2611/2275 out of 7776. */
  function roundOutcomes(aDice, dDice) {
    const key = aDice * 10 + dDice;
    if (outcomeCache.has(key)) return outcomeCache.get(key);
    const counts = new Map();
    let total = 0;
    const aTotal = Math.pow(6, aDice), dTotal = Math.pow(6, dDice);
    for (let ai = 0; ai < aTotal; ai++) {
      const a = new Array(aDice);
      let x = ai;   // first die is the most significant digit (same order as the original)
      for (let i = aDice - 1; i >= 0; i--) { a[i] = (x % 6) + 1; x = Math.floor(x / 6); }
      a.sort((p, q) => q - p);
      for (let di = 0; di < dTotal; di++) {
        const d = new Array(dDice);
        let y = di;
        for (let i = dDice - 1; i >= 0; i--) { d[i] = (y % 6) + 1; y = Math.floor(y / 6); }
        d.sort((p, q) => q - p);
        let al = 0, dl = 0;
        for (let i = 0; i < Math.min(aDice, dDice); i++) {
          if (a[i] > d[i]) dl++; else al++;
        }
        const k = al * 10 + dl;
        counts.set(k, (counts.get(k) || 0) + 1);
        total++;
      }
    }
    const out = [];
    for (const [k, v] of counts) out.push([Math.floor(k / 10), k % 10, v / total]);
    outcomeCache.set(key, out);
    return out;
  }

  // WIN[a][d] and SURV[a][d]: filled bottom-up, row by row (index 0 unused).
  const WIN = [];
  const SURV = [];

  function fillTables(attackers, defenders) {
    for (let a = 2; a <= attackers; a++) {
      if (!WIN[a]) { WIN[a] = [0]; SURV[a] = [0]; }
      const wrow = WIN[a], srow = SURV[a];
      for (let d = wrow.length; d <= defenders; d++) {
        let p = 0;
        for (const [al, dl, prob] of roundOutcomes(Math.min(3, a - 1), Math.min(2, d))) {
          const na = a - al, nd = d - dl;
          let sub;
          if (nd <= 0) sub = 1.0;
          else if (na <= 1) sub = 0.0;
          else sub = WIN[na][nd];
          p += prob * sub;
        }
        wrow.push(p);

        // expected survivors given the attack succeeds
        if (p <= 0) { srow.push(0.0); continue; }
        let total = 0.0;
        for (const [al, dl, prob] of roundOutcomes(Math.min(3, a - 1), Math.min(2, d))) {
          const na = a - al, nd = d - dl;
          if (nd <= 0) total += prob * na;
          else if (na <= 1) continue;
          else {
            const subWin = WIN[na][nd];
            if (subWin > 0) total += prob * subWin * SURV[na][nd];
          }
        }
        srow.push(total / p);
      }
    }
  }

  /* Exact probability the attacker conquers the tile, under the game's rules
   * (attacker always keeps 1 troop behind; fight while attacking > 1 and
   * defending > 0). 2 vs 1 is 41.7%, 3 vs 2 is 36.3%. */
  function attackWinProbability(attackers, defenders) {
    if (defenders <= 0) return 1.0;
    if (attackers <= 1) return 0.0;
    const c = capped(attackers, defenders);
    if (!WIN[c.a] || WIN[c.a].length <= c.d) fillTables(c.a, c.d);
    return WIN[c.a][c.d];
  }

  // Expected attacking troops left if the attack succeeds.
  function expectedSurvivingAttackers(attackers, defenders) {
    if (defenders <= 0) return attackers;
    if (attackers <= 1) return 0.0;
    const c = capped(attackers, defenders);
    attackWinProbability(attackers, defenders);
    return SURV[c.a][c.d] * c.scale;
  }

  /* The exact tables grow with attackers x defenders (3000 vs 3000 took about
   * 180 MB), so fights bigger than ODDS_CAP a side are looked up scaled down
   * to the cap, keeping the ratio; at that size the odds depend almost only
   * on the ratio. Survivors are scaled back up. Smaller fights are exact. */
  const ODDS_CAP = 200;
  function capped(a, d) {
    if (a <= ODDS_CAP && d <= ODDS_CAP) return { a: a, d: d, scale: 1 };
    const k = ODDS_CAP / Math.max(a, d);
    const ca = Math.max(2, Math.round(a * k)), cd = Math.max(1, Math.round(d * k));
    return { a: ca, d: cd, scale: a / ca };
  }

  // ---- board helpers ------------------------------------------------------
  // Sum of ENEMY troops on tiles next to t. n is the acting nation (its own
  // tiles are skipped), `exclude` is one more tile to ignore.
  function totalEnemyTroopsAdjacent(g, t, n, exclude) {
    let total = 0;
    for (const nb of g.map.nbrs[t]) {
      if (nb === exclude) continue;
      const o = g.owner[nb];
      if (o >= 0 && o !== n) total += g.troops[nb];
    }
    return total;
  }

  function enemyNeighbors(g, t, n) {
    const out = [];
    for (const nb of g.map.nbrs[t]) {
      const o = g.owner[nb];
      if (o >= 0 && o !== n) out.push(nb);
    }
    return out;
  }

  function wouldCompleteContinent(g, n, newT) {
    for (const c of g.map.continents) {
      if (c.tiles.indexOf(newT) < 0) continue;
      const needed = c.tiles.filter((t) => g.owner[t] !== SPACE);
      if (needed.length && needed.every((t) => g.owner[t] === n || t === newT)) return true;
    }
    return false;
  }

  function territoriesInOwnedContinents(g, n) {
    const protectedSet = new Set();
    for (const c of Game.ownedContinents(g, n)) for (const t of c.tiles) protectedSet.add(t);
    return protectedSet;
  }

  function continentProgressValue(g, n, target) {
    for (const c of g.map.continents) {
      if (c.tiles.indexOf(target) < 0) continue;
      const needed = c.tiles.filter((t) => g.owner[t] !== SPACE);
      if (!needed.length) return 0;
      const have = needed.filter((t) => g.owner[t] === n).length;
      const after = have + 1;
      if (after >= needed.length) return 0;
      const share = after / needed.length;
      const enemyLeft = needed.length - after;
      if (share >= 0.5 && enemyLeft <= 4) return c.bonus * share * 0.35;
      return 0;
    }
    return 0;
  }

  function continentValueOfTaking(g, n, target) {
    let value = 0;
    const defender = g.owner[target];
    for (const c of g.map.continents) {
      if (c.tiles.indexOf(target) < 0) continue;
      const needed = c.tiles.filter((t) => g.owner[t] !== SPACE);
      if (!needed.length) continue;
      const ownedAfter = needed.filter((t) => g.owner[t] === n || t === target).length;
      const missing = needed.length - ownedAfter;
      if (missing === 0) {
        value += c.bonus;
      } else {
        const share = ownedAfter / needed.length;
        value += c.bonus * 0.7 * (share * share) / (1 + missing);
      }
      if (needed.every((t) => g.owner[t] === defender)) value += c.bonus * 0.6;
    }
    return value;
  }

  // ---- conquest troop split ----------------------------------------------
  function decideBotConquestTroops(g, n, from, newT, attacking, level) {
    const maxMove = attacking > 1 ? attacking - 1 : 1;
    if (maxMove <= 1) return maxMove;
    if (level === 'easy') return g.randInt(1, maxMove);

    const threatNew = totalEnemyTroopsAdjacent(g, newT, n, from);
    if (level === 'medium') {
      // nothing left to guard at the source: take everything forward
      if (totalEnemyTroopsAdjacent(g, from, n, newT) === 0) return maxMove;
      const desired = Math.max(1, threatNew + 1);
      return Math.max(1, Math.min(desired, maxMove));
    }
    // hard / expert: split by the threat each tile faces
    const sourceThreat = totalEnemyTroopsAdjacent(g, from, n, newT);
    if (threatNew + sourceThreat === 0) return maxMove;
    let forward = pyRound(attacking * threatNew / (threatNew + sourceThreat));
    forward = Math.max(forward, Math.min(maxMove, threatNew + 1));
    return Math.max(1, Math.min(forward, maxMove));
  }

  // ---- attack scoring -----------------------------------------------------
  // threshold === null is the "no win-chance cut-off" mode used by expert.
  function scoreHardAttack(g, n, from, target, threshold, ctx) {
    const attackers = g.troops[from];
    const defenders = g.troops[target];
    const defNation = g.owner[target];

    const winP = attackWinProbability(attackers, defenders);
    if (winP < 0.35 && threshold !== null) return null;

    const survivors = expectedSurvivingAttackers(attackers, defenders);
    const threat = totalEnemyTroopsAdjacent(g, target, n, from);
    const holdability = survivors >= threat ? 1.0 : 0.5;

    let gain = 1.0 * holdability;
    gain += continentValueOfTaking(g, n, target) * 0.5;
    gain += continentProgressValue(g, n, target);
    if (g.states[defNation].length === 1) gain += 3.0;
    let friendly = 0;
    for (const nb of g.map.nbrs[target]) if (g.owner[nb] === n) friendly++;
    gain += 0.15 * friendly;

    if (ctx && ctx.table) {
      // Expert "table": weigh the target by how strong its nation is
      gain = gain * tableWeight(g, n, defNation, ctx) + tableEliminationBonus(g, n, defNation, ctx);
    } else {
      // a clear territory leader is treated as the bigger threat
      let leadSize = 0;
      for (let i = 0; i < 4; i++) leadSize = Math.max(leadSize, g.states[i].length);
      const leaders = [];
      for (let i = 0; i < 4; i++) if (g.states[i].length === leadSize) leaders.push(i);
      if (leaders.length === 1 && defNation === leaders[0] &&
          g.states[defNation].length > g.states[n].length) gain += 0.8;
    }

    const lossCost = 0.6 + 0.1 * totalEnemyTroopsAdjacent(g, from, n, target);
    const score = winP * gain - (1 - winP) * lossCost;
    if (threshold === null) return score;
    return score > -0.10 ? score : null;
  }

  function scoreExpertAttack(g, n, from, target, ctx) {
    const attackers = g.troops[from];
    const defenders = g.troops[target];

    const winP = attackWinProbability(attackers, defenders);
    if (winP < 0.30) return null;

    const base = scoreHardAttack(g, n, from, target, null, ctx);
    if (base === null) return null;

    const survivors = Math.max(2, pyRound(expectedSurvivingAttackers(attackers, defenders)));
    const garrison = decideBotConquestTroops(g, n, from, target, survivors, 'hard');
    const leftBehind = Math.max(1, survivors - garrison);

    let replyRisk = 0.0;
    for (const [tile, ours] of [[target, garrison], [from, leftBehind]]) {
      for (const sq of enemyNeighbors(g, tile, n)) {
        if (sq === target) continue;
        replyRisk = Math.max(replyRisk, attackWinProbability(g.troops[sq], ours));
      }
    }

    let chainValue = 0.0;
    for (const sq of enemyNeighbors(g, target, n)) {
      if (sq === from) continue;
      const follow = attackWinProbability(garrison, g.troops[sq]);
      if (follow > 0.4) chainValue = Math.max(chainValue, follow);
    }

    const score = base + 0.3 * chainValue - 1.8 * replyRisk * winP;
    return score > -0.10 ? score : null;
  }

  // ---- reinforcement choosers --------------------------------------------
  function chooseHardReinforcementSquare(g, n) {
    let bestSquare = null, bestScore = null;
    const list = g.states[n];
    const prot = territoriesInOwnedContinents(g, n);
    for (const t of list) {
      const threat = totalEnemyTroopsAdjacent(g, t, n);
      if (threat === 0) continue;
      let score = threat - g.troops[t];
      for (const nb of g.map.nbrs[t]) {
        if (g.owner[nb] !== n) {
          if (wouldCompleteContinent(g, n, nb)) score += 4;
        }
      }
      if (prot.has(t)) score += 3;
      if (bestScore === null || score > bestScore) { bestScore = score; bestSquare = t; }
    }
    if (bestSquare === null) bestSquare = list[g.randInt(0, list.length - 1)];
    return bestSquare;
  }

  function chooseExpertReinforcementSquare(g, n, pool, ctx) {
    const cands = [];
    for (const t of g.states[n]) {
      const adj = totalEnemyTroopsAdjacent(g, t, n);
      if (adj > 0) cands.push({ gap: adj - g.troops[t], t: t });
    }
    if (!cands.length) return chooseHardReinforcementSquare(g, n);
    cands.sort((a, b) => (b.gap - a.gap) || (b.t - a.t));
    let bestSquare = null, bestValue = null;
    for (const c of cands.slice(0, 6)) {
      const t = c.t;
      g.troops[t] += pool;                       // pretend we placed here
      let value = 0.0;
      for (const sq of enemyNeighbors(g, t, n)) {
        const s = scoreExpertAttack(g, n, t, sq, ctx);
        if (s !== null) value = Math.max(value, s);
      }
      value += 0.1 * Math.min(g.troops[t], totalEnemyTroopsAdjacent(g, t, n));
      g.troops[t] -= pool;                       // undo
      if (bestValue === null || value > bestValue) { bestValue = value; bestSquare = t; }
    }
    return bestSquare !== null ? bestSquare : chooseHardReinforcementSquare(g, n);
  }

  // ---- attacking ----------------------------------------------------------
  // Fight one battle for a bot and finish the conquest at once.
  function botAttack(g, n, from, to) {
    const res = Game.fightBattle(g, from, to);
    if (!res.ok) return;
    if (res.conquered) {
      const moved = decideBotConquestTroops(g, n, from, to, res.attacking, g.levels[n]);
      if (!g.quiet) g.log('Bot moves ' + moved + ' troops to ' + to + '.');
      Game.finishConquest(g, moved);
    } else {
      Game.checkVictory(g);
    }
  }

  function isEnemyTile(g, n, t) {
    return t >= 0 && g.owner[t] >= 0 && g.owner[t] !== n;   // off-board ids are OFF or undefined
  }

  function attackEasy(g, n) {
    const len = g.states[n].length;
    for (let i = 0; i < len && !g.over; i++) {
      const from = g.states[n][i];
      const sides = g.map.sides[from];           // a random side; may be open (-1)
      const enemy = sides[g.randInt(1, sides.length) - 1];
      if (isEnemyTile(g, n, enemy)) botAttack(g, n, from, enemy);
    }
  }

  /* Medium: keep taking the enemy tile it is most likely to win, as long as
   * the odds are at least MEDIUM_OPTS.minWin (exact dice odds, no continent or
   * threat weighing; that is what Hard adds). Up to MEDIUM_OPTS.maxAttacks attacks a turn. */
  const MEDIUM_OPTS = { minWin: 0.6, maxAttacks: 4 };
  function attackMedium(g, n) {
    for (let k = 0; k < MEDIUM_OPTS.maxAttacks && !g.over; k++) {
      let best = null, bestP = MEDIUM_OPTS.minWin;
      for (const from of g.states[n]) {
        if (g.troops[from] <= 1) continue;
        for (const enemy of g.map.nbrs[from]) {
          if (!isEnemyTile(g, n, enemy)) continue;
          const p = attackWinProbability(g.troops[from], g.troops[enemy]);
          if (p >= bestP) { bestP = p; best = [from, enemy]; }
        }
      }
      if (!best) return;
      botAttack(g, n, best[0], best[1]);
    }
  }

  // Medium reinforcement: the front tile with the best shot at its weakest
  // enemy neighbour (own troops minus that neighbour's). Random if no front.
  function chooseMediumReinforcementSquare(g, n) {
    let best = null, bestScore = null;
    for (const t of g.states[n]) {
      let weakest = null;
      for (const nb of enemyNeighbors(g, t, n)) {
        if (weakest === null || g.troops[nb] < weakest) weakest = g.troops[nb];
      }
      if (weakest === null) continue;
      const score = g.troops[t] - weakest;
      if (bestScore === null || score > bestScore) { bestScore = score; best = t; }
    }
    if (best === null) best = g.states[n][g.randInt(0, g.states[n].length - 1)];
    return best;
  }

  function attackScored(g, n, level) {
    let attackMade = true;
    let safety = 0;
    while (attackMade && safety < 40 && !g.over) {
      safety++;
      attackMade = false;
      let best = null, bestScore = 0;
      for (const from of g.states[n]) {
        if (g.troops[from] <= 1) continue;
        for (const enemy of g.map.nbrs[from]) {
          if (!isEnemyTile(g, n, enemy)) continue;
          const score = level === 'expert'
            ? scoreExpertAttack(g, n, from, enemy)
            : scoreHardAttack(g, n, from, enemy, 0.25);
          if (score === null) continue;
          if (score > bestScore) { bestScore = score; best = [from, enemy]; }
        }
      }
      if (best) {
        botAttack(g, n, best[0], best[1]);
        attackMade = true;
      }
    }
  }

  // ---- fortify ------------------------------------------------------------
  // Easy: one random move (random source with >1 troop, random connected target).
  function fortifyEasyOnce(g, n) {
    const list = g.states[n];
    if (list.length < 2) return;
    const sources = list.filter((t) => g.troops[t] > 1);
    if (!sources.length) return;
    const src = g.choice(sources);
    const conn = list.filter((t) => t !== src && Game.connected(g, n, src, t));
    if (!conn.length) return;
    const tgt = g.choice(conn);
    const moveAmt = g.randInt(1, g.troops[src] - 1);
    g.troops[src] -= moveAmt;
    g.troops[tgt] += moveAmt;
    g.log(NAMES[n] + ' (Easy) moved ' + moveAmt + ' troops from ' + src + ' to ' + tgt);
    g.emit({ type: 'move', nation: n, from: src, to: tgt, amount: moveAmt });
  }

  function fortifyEasy(g, n) {
    const moves = g.randInt(1, 3);
    for (let i = 0; i < moves; i++) fortifyEasyOnce(g, n);
  }

  // Medium: move up to 3 troops from the biggest stack with no enemy next to
  // it that is connected (through own tiles) to the front tile with the most
  // enemy neighbours, repeated until no such source is left (max 10).
  function fortifyMedium(g, n) {
    const list = g.states[n];
    const exposure = (t) => {
      let c = 0;
      for (const nb of g.map.sides[t]) if (nb < 0 || g.owner[nb] !== n) c++;
      return c;
    };
    // Target: the tile facing enemies with the most enemy neighbours; with no
    // enemy contact, the most exposed edge tile.
    const facing = list.filter((t) => enemyNeighbors(g, t, n).length > 0);
    const frontline = facing.length ? facing : list.filter((t) => exposure(t) > 0);
    if (!frontline.length) return;
    const tgt = facing.length
      ? argmax(facing, (t) => enemyNeighbors(g, t, n).length)
      : argmax(frontline, exposure);
    for (let move = 0; move < 10; move++) {
      // sources: tiles with no enemy next to them (space and the map edge
      // do not count as a threat)
      const safe = list.filter((t) => t !== tgt && g.troops[t] > 1 &&
        totalEnemyTroopsAdjacent(g, t, n) === 0 && !enemyNeighbors(g, t, n).length)
        .sort((a, b) => g.troops[b] - g.troops[a]);
      const src = safe.find((t) => Game.connected(g, n, t, tgt));
      if (src === undefined) break;
      const moveAmt = Math.min(g.troops[src] - 1, 3);
      g.troops[src] -= moveAmt;
      g.troops[tgt] += moveAmt;
      g.log(NAMES[n] + ' (Medium) moved ' + moveAmt + ' troops to reinforce ' + tgt);
      g.emit({ type: 'move', nation: n, from: src, to: tgt, amount: moveAmt });
    }
  }

  function fortifyHard(g, n) {
    const list = g.states[n];
    if (list.length < 2) return;
    const prot = territoriesInOwnedContinents(g, n);

    const requirement = (t) => {
      const threat = totalEnemyTroopsAdjacent(g, t, n);
      if (threat <= 0) return 0;
      let need = threat + 1;
      if (prot.has(t)) need = Math.trunc(need * 1.5);
      return need;
    };
    const byValueThenTile = (a, b) => (b[0] - a[0]) || (b[1] - a[1]);

    for (let pass = 0; pass < 12; pass++) {
      const needs = [], surpluses = [];
      for (const t of list) {
        const want = requirement(t);
        const have = g.troops[t];
        if (have < want) needs.push([want - have, t]);
        else if (have - 1 > want) surpluses.push([have - 1 - want, t]);
      }
      if (!needs.length || !surpluses.length) break;
      needs.sort(byValueThenTile);
      surpluses.sort(byValueThenTile);

      const [gap, tgt] = needs[0];
      let movedAny = false;
      for (const [spare, src] of surpluses) {
        if (src === tgt || !Game.connected(g, n, src, tgt)) continue;
        const moveAmt = Math.min(spare, gap, g.troops[src] - 1);
        if (moveAmt <= 0) continue;
        g.troops[src] -= moveAmt;
        g.troops[tgt] += moveAmt;
        g.log(NAMES[n] + ' (Hard) moved ' + moveAmt + ' troops ' + src + ' -> ' + tgt);
        g.emit({ type: 'move', nation: n, from: src, to: tgt, amount: moveAmt });
        movedAny = true;
        break;
      }
      if (!movedAny) break;
    }

    // Second pass: send idle backline stacks to the busiest border.
    let frontline = list.filter((t) => totalEnemyTroopsAdjacent(g, t, n) > 0);
    if (!frontline.length) return;
    const hottest = argmax(frontline, (t) => totalEnemyTroopsAdjacent(g, t, n));

    for (let pass = 0; pass < 6; pass++) {
      const idle = [];
      for (const t of list) {
        if (totalEnemyTroopsAdjacent(g, t, n) === 0 && g.troops[t] > 1) idle.push([g.troops[t], t]);
      }
      if (!idle.length) break;
      idle.sort(byValueThenTile);
      let movedAny = false;
      for (const [, src] of idle) {
        if (src === hottest || !Game.connected(g, n, src, hottest)) continue;
        const moveAmt = g.troops[src] - 1;
        g.troops[src] -= moveAmt;
        g.troops[hottest] += moveAmt;
        g.log(NAMES[n] + ' (Hard) sent ' + moveAmt + ' idle troops ' + src + ' -> ' + hottest);
        g.emit({ type: 'move', nation: n, from: src, to: hottest, amount: moveAmt });
        movedAny = true;
        break;
      }
      if (!movedAny) break;
    }

    // Consolidation: march surplus troops to the best staging tile.
    frontline = list.filter((t) => totalEnemyTroopsAdjacent(g, t, n) > 0);
    if (!frontline.length) return;

    const stagingValue = (t) => {
      let value = 0.0;
      for (const nb of g.map.nbrs[t]) {
        if (g.owner[nb] === n) continue;
        if (g.owner[nb] < 0) continue;
        value += 3.0 / (1 + g.troops[nb]);
        value += continentProgressValue(g, n, nb);
        if (wouldCompleteContinent(g, n, nb)) value += 2.0;
      }
      return value;
    };

    const staging = argmax(frontline, stagingValue);
    if (stagingValue(staging) <= 0) return;

    for (let pass = 0; pass < 10; pass++) {
      const donors = [];
      for (const t of list) {
        if (t === staging) continue;
        const spare = g.troops[t] - 1 - requirement(t);
        if (spare > 0 && Game.connected(g, n, t, staging)) donors.push([spare, t]);
      }
      if (!donors.length) break;
      donors.sort(byValueThenTile);
      const [spare, src] = donors[0];
      g.troops[src] -= spare;
      g.troops[staging] += spare;
      g.log(NAMES[n] + ' (Hard) massed ' + spare + ' troops ' + src + ' -> ' + staging);
      g.emit({ type: 'move', nation: n, from: src, to: staging, amount: spare });
    }
  }

  // ---- sweeper (bench only): a simple scripted human ----------------------
  function enemyAdj(g, n, t) {
    const out = [];
    for (const nb of g.map.nbrs[t]) if (isEnemyTile(g, n, nb)) out.push(nb);
    return out;
  }
  function weakestOf(g, tiles) {
    let w = tiles[0];
    for (const x of tiles) if (g.troops[x] < g.troops[w]) w = x;
    return w;
  }
  function sweeperReinforce(g, n, pool) {
    let best = null, bt = -1, bw = 0;
    for (const t of g.states[n]) {
      const e = enemyAdj(g, n, t);
      if (!e.length) continue;
      const w = g.troops[weakestOf(g, e)];
      if (g.troops[t] > bt || (g.troops[t] === bt && w < bw)) { best = t; bt = g.troops[t]; bw = w; }
    }
    if (best === null) best = g.states[n][0];
    g.troops[best] += pool;
    g.emit({ type: 'place', nation: n, tile: best, amount: pool });
  }
  function sweeperAttack(g, n) {
    for (let i = 0; i < 60 && !g.over; i++) {
      let from = null;
      for (const t of g.states[n]) {
        if (g.troops[t] > 1 && enemyAdj(g, n, t).length && (from === null || g.troops[t] > g.troops[from])) from = t;
      }
      if (from === null) return;
      const to = weakestOf(g, enemyAdj(g, n, from));
      if (attackWinProbability(g.troops[from], g.troops[to]) < 0.6) return;
      const res = Game.fightBattle(g, from, to);
      if (!res.ok) return;
      if (res.conquered) Game.finishConquest(g, Math.max(1, res.attacking - 1));
    }
  }
  function sweeperFortify(g, n) {
    const list = g.states[n];
    const front = list.filter((t) => enemyAdj(g, n, t).length);
    if (!front.length) return;
    for (const src of list.slice()) {
      if (g.troops[src] <= 1 || enemyAdj(g, n, src).length) continue;
      const cands = front.filter((t) => Game.connected(g, n, src, t));
      if (!cands.length) continue;
      const tgt = argmax(cands, (t) => g.troops[t]);
      const amt = g.troops[src] - 1;
      g.troops[src] -= amt;
      g.troops[tgt] += amt;
      g.emit({ type: 'move', nation: n, from: src, to: tgt, amount: amt });
    }
  }

  // ---- Expert (current) ---------------------------------------------------
  /* Each idea is a separate switch so the bench can measure it alone.
   *   table    weigh targets by nation strength (troops + 3 x income)
   *   exposure fortify to a danger level, and stop attacking when the
   *            realm's border could not be covered afterwards
   *   timing   hold the stack when no attack scores above `strike`
   *   choke    owned continents only defend their outside border
   */
  const EXPERT_OPTS = {
    table: true, exposure: false, timing: false, choke: false,
    wLo: 0.5, wHi: 2.0, wSlope: 1.0, elim: 3, leaderPen: 0.5,
    dangerOpen: 0.5, dangerOwned: 0.35, reqCap: 24, stopDanger: 0.5,
    strike: 0.25, maxSkip: 2, stop: false,
  };

  function nationIncomes(g) {
    const inc = [0, 0, 0, 0];
    for (let m = 0; m < 4; m++) if (g.states[m].length) inc[m] = Game.calculateReinforcements(g, m);
    return inc;
  }

  function makeTable(g, n) {
    const O = EXPERT_OPTS;
    const S = [0, 0, 0, 0];
    let total = 0, leader = -1;
    for (let m = 0; m < 4; m++) {
      if (!g.states[m].length) continue;
      S[m] = Game.totalTroops(g, m) + 3 * Game.calculateReinforcements(g, m);
      total += S[m];
      if (leader < 0 || S[m] > S[leader]) leader = m;
    }
    let pressure = false;
    if (leader >= 0 && leader !== n && S[leader] > S[n]) {
      for (const t of g.states[n]) {
        for (const nb of g.map.nbrs[t]) if (g.owner[nb] === leader) { pressure = true; break; }
        if (pressure) break;
      }
    }
    return { table: O.table, S: S, total: total, leader: leader, pressure: pressure };
  }

  function tableWeight(g, n, d, ctx) {
    const O = EXPERT_OPTS;
    const share = ctx.total > 0 ? ctx.S[d] / ctx.total : 0.25;
    let w = 1 + O.wSlope * (share - 0.25) / 0.25;
    w = Math.max(O.wLo, Math.min(O.wHi, w));
    if (ctx.pressure && d !== ctx.leader && ctx.S[d] < 0.6 * ctx.S[ctx.leader]) w *= O.leaderPen;
    return w;
  }

  // Extra value when the target's nation is nearly gone and we can finish it.
  function tableEliminationBonus(g, n, d, ctx) {
    const len = g.states[d].length;
    if (len < 2 || len > 3) return 0;
    let theirs = 0;
    for (const t of g.states[d]) theirs += g.troops[t];
    let avail = 0;
    for (const t of g.states[n]) {
      if (g.troops[t] > 1 && enemyNeighbors(g, t, n).some((e) => g.owner[e] === d)) avail += g.troops[t] - 1;
    }
    if (theirs > 0.8 * avail) return 0;
    return EXPERT_OPTS.elim * (len === 2 ? 1 : 0.5);
  }

  function breaksContinent(g, target) {
    const defender = g.owner[target];
    for (const c of g.map.continents) {
      if (c.tiles.indexOf(target) < 0) continue;
      const needed = c.tiles.filter((t) => g.owner[t] !== SPACE);
      if (needed.length && needed.every((t) => g.owner[t] === defender)) return true;
    }
    return false;
  }

  // Chance that the strongest next-turn attack on tile t, with c troops there, succeeds.
  function dangerAt(g, n, t, c, inc) {
    let worst = 0;
    for (const sq of enemyNeighbors(g, t, n)) {
      const p = attackWinProbability(g.troops[sq] + inc[g.owner[sq]], c);
      if (p > worst) worst = p;
    }
    return worst;
  }

  // Smallest troop count that brings the danger on tile t below `limit`.
  function exposureRequirement(g, n, t, inc, limit) {
    let top = 0;
    for (const sq of enemyNeighbors(g, t, n)) top = Math.max(top, g.troops[sq] + inc[g.owner[sq]]);
    if (top <= 0) return 0;
    const cap = Math.min(EXPERT_OPTS.reqCap, top + 1);
    let c = 1;
    while (c < cap && dangerAt(g, n, t, c, inc) >= limit) c++;
    return c;
  }

  /* True when the owned continents already have a tile in real danger and
   * the spare troops elsewhere (leaving out the attacking stack) cannot fix it. */
  function borderUncoverable(g, n, from) {
    const O = EXPERT_OPTS;
    const prot = territoriesInOwnedContinents(g, n);
    if (!prot.size) return false;
    const inc = nationIncomes(g);
    let deficit = 0, supply = 0;
    for (const t of g.states[n]) {
      const have = g.troops[t];
      const threat = totalEnemyTroopsAdjacent(g, t, n);
      if (prot.has(t) && threat > 0 && dangerAt(g, n, t, have, inc) > O.stopDanger) {
        deficit += exposureRequirement(g, n, t, inc, O.dangerOwned) - have;
      } else if (t !== from && have > 1) {
        const req = threat > 0 ? exposureRequirement(g, n, t, inc, prot.has(t) ? O.dangerOwned : O.dangerOpen) : 0;
        supply += Math.max(0, have - 1 - req);
      }
    }
    return deficit > supply;
  }

  // allow(enemyTile) optionally limits which tiles may be attacked (search plans).
  function attackExpert(g, n, allow) {
    const O = EXPERT_OPTS;
    if (!g.xSkips) g.xSkips = [0, 0, 0, 0];
    let attackedThisTurn = false;
    for (let safety = 0; safety < 40 && !g.over; safety++) {
      const ctx = O.table ? makeTable(g, n) : null;
      let best = null, bestScore = 0, reach = false;
      for (const from of g.states[n]) {
        if (g.troops[from] <= 1) continue;
        for (const enemy of g.map.nbrs[from]) {
          if (!isEnemyTile(g, n, enemy)) continue;
          if (allow && !allow(enemy)) continue;
          const score = scoreExpertAttack(g, n, from, enemy, ctx);
          if (score === null) continue;
          if (O.timing && !reach && attackWinProbability(g.troops[from], g.troops[enemy]) >= 0.4 &&
              (wouldCompleteContinent(g, n, enemy) || breaksContinent(g, enemy))) reach = true;
          if (score > bestScore) { bestScore = score; best = [from, enemy]; }
        }
      }
      if (!best) break;
      if (O.timing && bestScore < O.strike && !reach) {
        if (attackedThisTurn) break;
        if (g.xSkips[n] < O.maxSkip) { g.xSkips[n]++; break; }
      }
      if (O.exposure && O.stop && borderUncoverable(g, n, best[0])) break;
      botAttack(g, n, best[0], best[1]);
      attackedThisTurn = true;
      g.xSkips[n] = 0;
    }
  }

  function fortifyExpert(g, n) {
    const list = g.states[n];
    if (list.length < 2) return;
    const prot = territoriesInOwnedContinents(g, n);

    const O = EXPERT_OPTS;
    const inc = O.exposure ? nationIncomes(g) : null;
    const reqCache = new Map();
    const requirement = (t) => {
      const threat = totalEnemyTroopsAdjacent(g, t, n);
      if (threat <= 0) return 0;
      if (O.exposure) {
        let r = reqCache.get(t);
        if (r === undefined) {
          r = exposureRequirement(g, n, t, inc, prot.has(t) ? O.dangerOwned : O.dangerOpen);
          reqCache.set(t, r);
        }
        return r;
      }
      let need = threat + 1;
      if (prot.has(t)) need = Math.trunc(need * 1.5);
      return need;
    };
    const contBorder = (t) => O.choke && prot.has(t) && totalEnemyTroopsAdjacent(g, t, n) > 0;
    const byValueThenTile = (a, b) => (b[0] - a[0]) || (b[1] - a[1]);

    for (let pass = 0; pass < 12; pass++) {
      const needs = [], surpluses = [];
      for (const t of list) {
        const want = requirement(t);
        const have = g.troops[t];
        if (have < want) needs.push([want - have, t]);
        else if (have - 1 > want) surpluses.push([have - 1 - want, t]);
      }
      if (!needs.length || !surpluses.length) break;
      needs.sort(byValueThenTile);
      surpluses.sort(byValueThenTile);

      const [gap, tgt] = needs[0];
      let movedAny = false;
      for (const [spare, src] of surpluses) {
        if (src === tgt || !Game.connected(g, n, src, tgt)) continue;
        const moveAmt = Math.min(spare, gap, g.troops[src] - 1);
        if (moveAmt <= 0) continue;
        g.troops[src] -= moveAmt;
        g.troops[tgt] += moveAmt;
        if (!g.quiet) g.log(NAMES[n] + ' (Expert) moved ' + moveAmt + ' troops ' + src + ' -> ' + tgt);
        g.emit({ type: 'move', nation: n, from: src, to: tgt, amount: moveAmt });
        movedAny = true;
        break;
      }
      if (!movedAny) break;
    }

    // Second pass: send idle backline stacks to the busiest border.
    let frontline = list.filter((t) => totalEnemyTroopsAdjacent(g, t, n) > 0);
    if (!frontline.length) return;
    const hottest = argmax(frontline, (t) => totalEnemyTroopsAdjacent(g, t, n));

    for (let pass = 0; pass < 6; pass++) {
      const idle = [];
      for (const t of list) {
        if (totalEnemyTroopsAdjacent(g, t, n) === 0 && g.troops[t] > 1) idle.push([g.troops[t], t]);
      }
      if (!idle.length) break;
      idle.sort(byValueThenTile);
      let movedAny = false;
      for (const [, src] of idle) {
        let dest = hottest;
        if (O.choke && prot.has(src)) {
          // interior of an owned continent: feed that continent's weakest border tile
          const gate = frontline.filter((t) => prot.has(t) && t !== src && Game.connected(g, n, src, t));
          if (gate.length) dest = argmax(gate, (t) => totalEnemyTroopsAdjacent(g, t, n) - g.troops[t]);
        }
        if (src === dest || !Game.connected(g, n, src, dest)) continue;
        const moveAmt = g.troops[src] - 1;
        g.troops[src] -= moveAmt;
        g.troops[dest] += moveAmt;
        if (!g.quiet) g.log(NAMES[n] + ' (Expert) sent ' + moveAmt + ' idle troops ' + src + ' -> ' + dest);
        g.emit({ type: 'move', nation: n, from: src, to: dest, amount: moveAmt });
        movedAny = true;
        break;
      }
      if (!movedAny) break;
    }

    // Consolidation: march surplus troops to the best staging tile.
    frontline = list.filter((t) => totalEnemyTroopsAdjacent(g, t, n) > 0);
    if (!frontline.length) return;

    const stagingValue = (t) => {
      let value = 0.0;
      for (const nb of g.map.nbrs[t]) {
        if (g.owner[nb] === n) continue;
        if (g.owner[nb] < 0) continue;
        value += 3.0 / (1 + g.troops[nb]);
        value += continentProgressValue(g, n, nb);
        if (wouldCompleteContinent(g, n, nb)) value += 2.0;
      }
      return value;
    };

    const staging = argmax(frontline, stagingValue);
    if (stagingValue(staging) <= 0) return;

    for (let pass = 0; pass < 10; pass++) {
      const donors = [];
      for (const t of list) {
        if (t === staging || contBorder(t)) continue;
        const spare = g.troops[t] - 1 - requirement(t);
        if (spare > 0 && Game.connected(g, n, t, staging)) donors.push([spare, t]);
      }
      if (!donors.length) break;
      donors.sort(byValueThenTile);
      const [spare, src] = donors[0];
      g.troops[src] -= spare;
      g.troops[staging] += spare;
      if (!g.quiet) g.log(NAMES[n] + ' (Expert) massed ' + spare + ' troops ' + src + ' -> ' + staging);
      g.emit({ type: 'move', nation: n, from: src, to: staging, amount: spare });
    }
  }


  // ---- hunter (bench only): a sharper scripted human ----------------------
  const HUNTER_OPTS = { skip: 3, avoidStrong: false, prefWeak: false, finish: true, holdP: 0.7 };
  function hunterAttack(g, n) {
    if (!g.hSkips) g.hSkips = [0, 0, 0, 0];
    for (let i = 0; i < 60 && !g.over; i++) {
      let from = null;
      for (const t of g.states[n]) {
        if (g.troops[t] > 1 && enemyAdj(g, n, t).length && (from === null || g.troops[t] > g.troops[from])) from = t;
      }
      if (from === null) return;
      const T = [0, 0, 0, 0];
      let strongest = -1, weakest = -1;
      for (let m = 0; m < 4; m++) {
        if (m === n || !g.states[m].length) continue;
        T[m] = Game.totalTroops(g, m);
        if (strongest < 0 || T[m] > T[strongest]) strongest = m;
        if (weakest < 0 || T[m] < T[weakest]) weakest = m;
      }
      let cands = enemyAdj(g, n, from).filter((e) => attackWinProbability(g.troops[from], g.troops[e]) >= 0.6);
      if (!cands.length) return;
      const soft = cands.filter((e) => g.owner[e] !== strongest);
      if (soft.length && HUNTER_OPTS.avoidStrong) cands = soft;
      const rank = (e) => (HUNTER_OPTS.finish && g.states[g.owner[e]].length === 1 ? -1e6 : 0) +
        (HUNTER_OPTS.prefWeak ? T[g.owner[e]] * 100 : 0) + g.troops[e];
      let to = cands[0];
      for (const e of cands) if (rank(e) < rank(to)) to = e;
      if (i === 0) {
        const good = wouldCompleteContinent(g, n, to) || breaksContinent(g, to) ||
          g.owner[to] === weakest || g.states[g.owner[to]].length === 1;
        if (!good && attackWinProbability(g.troops[from], g.troops[to]) < HUNTER_OPTS.holdP && g.hSkips[n] < HUNTER_OPTS.skip) { g.hSkips[n]++; return; }
      }
      g.hSkips[n] = 0;
      const res = Game.fightBattle(g, from, to);
      if (!res.ok) return;
      if (res.conquered) Game.finishConquest(g, Math.max(1, res.attacking - 1));
    }
  }

  // Cheap reinforcement choice for look-ahead rollouts: the tile with the
  // biggest gap between adjacent enemy troops and its own troops.
  function rolloutSquare(g, n) {
    let best = -1, bestGap = -1e9;
    for (const t of g.states[n]) {
      const adj = totalEnemyTroopsAdjacent(g, t, n);
      if (adj <= 0) continue;
      const gap = adj - g.troops[t];
      if (gap > bestGap || (gap === bestGap && t > best)) { bestGap = gap; best = t; }
    }
    return best >= 0 ? best : g.states[n][0];
  }

  // ---- one full bot turn --------------------------------------------------
  function botTurn(g, n) {
    const level = g.levels[n];
    if ((level === 'expert' || level === 'search' || level === 'leader') && NineBots.searchHook && g.states[n].length > 0) {
      NineBots.searchHook(g, n);
      return;
    }
    botTurnAs(g, n, level);
  }

  function botTurnAs(g, n, level) {
    const list = g.states[n];
    // 'expert' searches when search.js is loaded ('leader' = the bench-only
    // search that also scores how strong the leading rival is); 'expert2' is the frozen
    // one-pass Expert; 'rollout' is the cheap version used inside the search.
    if (level === 'expert2' || level === 'search' || level === 'leader') level = 'expert';
    if (list.length > 0) {
      const reinforcements = Game.calculateReinforcements(g, n);
      if (!g.quiet) {
        const bonusMsg = Game.continentBonusMessage(g, n);
        if (bonusMsg) g.log(NAMES[n] + bonusMsg);
      }
      if (level === 'sweeper' || level === 'hunter') {
        sweeperReinforce(g, n, reinforcements);
        if (level === 'hunter') hunterAttack(g, n); else sweeperAttack(g, n);
        if (g.over) return;
        sweeperFortify(g, n);
        return;
      }
      if (level === 'expert1') level = 'expert-old';
      let square;
      if (level === 'rollout') square = rolloutSquare(g, n);
      else if (level === 'expert') {
        square = chooseExpertReinforcementSquare(g, n, reinforcements, EXPERT_OPTS.table ? makeTable(g, n) : null);
      } else if (level === 'expert-old') square = chooseExpertReinforcementSquare(g, n, reinforcements);
      else if (level === 'hard') square = chooseHardReinforcementSquare(g, n);
      else if (level === 'medium') square = chooseMediumReinforcementSquare(g, n);
      else square = list[g.randInt(0, list.length - 1)];
      g.troops[square] += reinforcements;
      g.emit({ type: 'place', nation: n, tile: square, amount: reinforcements });

      if (level === 'easy') attackEasy(g, n);
      else if (level === 'medium') attackMedium(g, n);
      else if (level === 'expert' || level === 'rollout') attackExpert(g, n);
      else attackScored(g, n, level === 'expert-old' ? 'expert' : level);
    }
    if (g.over) return;
    if (level === 'easy') fortifyEasy(g, n);
    else if (level === 'medium') fortifyMedium(g, n);
    else if (level === 'expert' || level === 'rollout') fortifyExpert(g, n);
    else fortifyHard(g, n);       // hard and the frozen expert1
  }

  Game.setBotRunner(botTurn);

  const NineBots = {
    roundOutcomes: roundOutcomes,
    attackWinProbability: attackWinProbability,
    expectedSurvivingAttackers: expectedSurvivingAttackers,
    decideBotConquestTroops: decideBotConquestTroops,
    scoreHardAttack: scoreHardAttack, scoreExpertAttack: scoreExpertAttack,
    chooseHardReinforcementSquare: chooseHardReinforcementSquare,
    chooseExpertReinforcementSquare: chooseExpertReinforcementSquare,
    fortifyEasy: fortifyEasy, fortifyEasyOnce: fortifyEasyOnce,
    fortifyMedium: fortifyMedium, fortifyHard: fortifyHard,
    chooseMediumReinforcementSquare: chooseMediumReinforcementSquare, attackMedium: attackMedium,
    searchHook: null,
    internals: {
      makeTable: makeTable, attackExpert: attackExpert, fortifyExpert: fortifyExpert,
      enemyNeighbors: enemyNeighbors, totalEnemyTroopsAdjacent: totalEnemyTroopsAdjacent,
      scoreExpertAttack: scoreExpertAttack, isEnemyTile: isEnemyTile,
      continentValueOfTaking: continentValueOfTaking, wouldCompleteContinent: wouldCompleteContinent,
      rolloutSquare: rolloutSquare, botTurnAs: botTurnAs, EXPERT_OPTS: EXPERT_OPTS,
    },
    botTurn: botTurn, EXPERT_OPTS: EXPERT_OPTS, HUNTER_OPTS: HUNTER_OPTS, MEDIUM_OPTS: MEDIUM_OPTS,
  };

  if (typeof window !== 'undefined') root.NineBots = NineBots;
  if (typeof module !== 'undefined' && module.exports) module.exports = NineBots;
})(typeof window !== 'undefined' ? window : globalThis);

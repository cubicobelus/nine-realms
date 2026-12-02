/* Nine Realms: Wilds - organic map generator. No DOM access.
 *
 * NineMapGen.generate(seed) returns a map object for game.js (see
 * finishMap there) plus a `wilds` block the board draws from. Same seed,
 * same map.
 *
 * How it works, on a raster of CELL-pixel cells over the W x H board:
 *   1. Land: smooth value noise plus a falloff toward the edges; above a
 *      threshold is land, the rest is sea (lakes come out of the same noise).
 *   2. Realms: seed points spread over the land (Poisson-like spacing); every
 *      land cell belongs to its nearest point. Slivers are dropped and the
 *      cells handed to their neighbours.
 *   3. Mountains: a few realms on the noise ridges become impassable peaks,
 *      but never where that would cut the map in two.
 *   4. Links: two realms are neighbours if they share a real border (not a
 *      corner). Separate islands get a sea lane to the nearest realm across
 *      the water, so every realm can be reached.
 *   5. Continents: grown from spread-out starting realms until all land is
 *      claimed, so their sizes differ. Bonus comes from border links
 *      (game.js finishMap).
 * Realms touching the sea get an open side (-1), like the board edge on the
 * classic grid: it counts as exposure for the bots.
 */
(function (root) {
  'use strict';

  const Game = (typeof module !== 'undefined' && module.exports)
    ? require('./game.js') : root.NineGame;

  const W = 580, H = 560, CELL = 2;
  const GW = W / CELL, GH = H / CELL;
  const WATER = -1, PEAK = -2;

  const CONT_COLORS = ['#7b3fa0', '#8a5a2b', '#5f6b73', '#c2457a', '#2f8f8a',
    '#b8860b', '#24408e', '#7a1f2b', '#4d7a2a', '#a0522d', '#3d6e8f'];
  const SYL1 = ['Ash', 'Bor', 'Cael', 'Dun', 'Eld', 'Fen', 'Gal', 'Hol', 'Ister', 'Kel', 'Lor',
    'Mor', 'Nor', 'Oak', 'Pell', 'Quar', 'Rav', 'Sel', 'Thorn', 'Ul', 'Vale', 'Wyn', 'Yar'];
  const PRE = ['Alder', 'Bracken', 'Briar', 'Cold', 'Crow', 'Dusk', 'Elm', 'Fallow', 'Gorse', 'Grey',
    'Hawk', 'High', 'Iron', 'Kings', 'Lark', 'Low', 'Mill', 'Moss', 'North', 'Pine', 'Red', 'Rook',
    'Salt', 'South', 'Stag', 'Stone', 'Swan', 'Thistle', 'West', 'Wolf', 'Yew'];
  const POST = ['ford', 'by', 'ton', 'wick', 'stead', 'combe', 'field', 'hurst', 'ley', 'mouth',
    'bridge', 'dale', 'brook', 'well', 'hold', 'stow', 'thorpe', 'barrow'];
  const SYL2 = ['wood', 'mere', 'reach', 'moor', 'fell', 'gate', 'holm', 'march', 'shire',
    'crest', 'fen', 'deep', 'wold', 'mark', 'strand', 'haven', 'ridge', 'vale'];

  // ---- noise ----------------------------------------------------------------
  function makeNoise(rand) {
    const P = 64;
    const grid = new Float32Array(P * P);
    for (let i = 0; i < grid.length; i++) grid[i] = rand();
    const at = (x, y) => grid[((y % P + P) % P) * P + ((x % P + P) % P)];
    const smooth = (t) => t * t * (3 - 2 * t);
    function value(x, y) {
      const x0 = Math.floor(x), y0 = Math.floor(y);
      const fx = smooth(x - x0), fy = smooth(y - y0);
      const a = at(x0, y0), b = at(x0 + 1, y0), c = at(x0, y0 + 1), d = at(x0 + 1, y0 + 1);
      return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
    }
    return function fbm(x, y) {
      let sum = 0, amp = 0.5, f = 1, norm = 0;
      for (let o = 0; o < 4; o++) { sum += amp * value(x * f, y * f); norm += amp; amp *= 0.5; f *= 2; }
      return sum / norm;
    };
  }

  function generate(seed, opts) {
    opts = opts || {};
    const target = opts.realms || 46;
    for (let attempt = 0; attempt < 20; attempt++) {
      const s = Math.floor(Game.mulberry32(((seed >>> 0) ^ 0x9E3779B9) + attempt * 7919)() * 4294967296) >>> 0;
      const m = tryGenerate(s, target);
      if (m) { m.seed = seed >>> 0; return m; }
    }
    throw new Error('mapgen: no usable map for seed ' + seed);
  }

  function tryGenerate(s, target) {
    const rand = Game.mulberry32(s);
    const noise = makeNoise(rand);
    const ox = rand() * 50, oy = rand() * 50;

    // 1. land and height. The sea level is set so that 46-58% of the board
    // is land, then heights are shifted so sea level sits at 0.42.
    const height = new Float32Array(GW * GH);
    for (let y = 0; y < GH; y++) {
      for (let x = 0; x < GW; x++) {
        const nx = x / GW * 2 - 1, ny = y / GH * 2 - 1;
        const fall = Math.pow(Math.max(Math.abs(nx), Math.abs(ny)) * 0.55 + Math.hypot(nx, ny) * 0.45, 2.2);
        height[y * GW + x] = noise(ox + x / 34, oy + y / 34) - fall * 0.55;
      }
    }
    const sorted = Float32Array.from(height).sort();
    const sea = sorted[Math.floor(sorted.length * (1 - (0.46 + rand() * 0.12)))];
    const land = new Uint8Array(GW * GH);
    let landCount = 0;
    for (let c = 0; c < height.length; c++) {
      height[c] += 0.42 - sea;
      if (height[c] > 0.42) { land[c] = 1; landCount++; }
    }

    // 2. realm points over the land
    const minD = Math.sqrt(landCount / target) * 0.86;
    const pts = [];
    for (let tries = 0; tries < 6000 && pts.length < target * 1.15; tries++) {
      const x = rand() * GW, y = rand() * GH;
      const xi = Math.floor(x), yi = Math.floor(y);
      if (!land[yi * GW + xi]) continue;
      let ok = true;
      for (const p of pts) if ((p.x - x) * (p.x - x) + (p.y - y) * (p.y - y) < minD * minD) { ok = false; break; }
      if (ok) pts.push({ x: x, y: y });
    }

    let label = assign(land, pts);
    // drop slivers (under 35% of the average area) and reassign once
    let area = areas(label, pts.length);
    const avg = landCount / pts.length;
    const keep = pts.filter((p, i) => area[i] >= avg * 0.35);
    if (keep.length < 12) return null;
    label = assign(land, keep);
    area = areas(label, keep.length);
    const n0 = keep.length;

    // links between point regions, with shared border length
    const border = new Map();
    const key = (a, b) => (a < b ? a * 1000 + b : b * 1000 + a);
    for (let y = 0; y < GH; y++) {
      for (let x = 0; x < GW; x++) {
        const a = label[y * GW + x];
        if (a < 0) continue;
        if (x + 1 < GW) { const b = label[y * GW + x + 1]; if (b >= 0 && b !== a) border.set(key(a, b), (border.get(key(a, b)) || 0) + 1); }
        if (y + 1 < GH) { const b = label[(y + 1) * GW + x]; if (b >= 0 && b !== a) border.set(key(a, b), (border.get(key(a, b)) || 0) + 1); }
      }
    }
    const adj = [];
    for (let i = 0; i < n0; i++) adj.push([]);
    for (const [k, len] of border) {
      if (len < 3) continue;                 // corner touch, not a border
      const a = Math.floor(k / 1000), b = k % 1000;
      adj[a].push(b); adj[b].push(a);
    }

    // 3. mountains: highest regions, kept only if the rest stays connected
    const heightOf = keep.map((p) => height[Math.floor(p.y) * GW + Math.floor(p.x)]);
    const order = keep.map((p, i) => i).sort((a, b) => heightOf[b] - heightOf[a]);
    const peak = new Uint8Array(n0);
    const wantPeaks = Math.max(2, Math.round(n0 * 0.08));
    let peaks = 0;
    for (const i of order) {
      if (peaks >= wantPeaks) break;
      if (adj[i].length < 2) continue;
      const before = componentCount(adj, peak);
      peak[i] = 1;
      if (componentCount(adj, peak) > before) { peak[i] = 0; continue; }
      peaks++;
    }

    // renumber playable realms 0..N-1 (peaks become PEAK cells)
    const idOf = new Int32Array(n0).fill(-1);
    let N = 0;
    for (let i = 0; i < n0; i++) if (!peak[i]) idOf[i] = N++;
    const cells = new Int16Array(GW * GH);
    for (let c = 0; c < cells.length; c++) {
      const l = label[c];
      cells[c] = l < 0 ? WATER : peak[l] ? PEAK : idOf[l];
    }
    const nb = [];
    for (let i = 0; i < N; i++) nb.push([]);
    for (let i = 0; i < n0; i++) {
      if (peak[i]) continue;
      for (const j of adj[i]) if (!peak[j]) nb[idOf[i]].push(idOf[j]);
    }

    // centroids and coast
    const cx = new Float64Array(N), cy = new Float64Array(N), cnt = new Int32Array(N);
    const coast = new Uint8Array(N);
    for (let y = 0; y < GH; y++) {
      for (let x = 0; x < GW; x++) {
        const t = cells[y * GW + x];
        if (t < 0) continue;
        cx[t] += x; cy[t] += y; cnt[t]++;
        if ((x > 0 && cells[y * GW + x - 1] === WATER) || (x + 1 < GW && cells[y * GW + x + 1] === WATER) ||
            (y > 0 && cells[(y - 1) * GW + x] === WATER) || (y + 1 < GH && cells[(y + 1) * GW + x] === WATER)) coast[t] = 1;
      }
    }
    const centroid = [];
    for (let t = 0; t < N; t++) {
      // the badge sits on the realm's own cell nearest its centre of mass
      let mx = cx[t] / cnt[t], my = cy[t] / cnt[t];
      if (cells[Math.round(my) * GW + Math.round(mx)] !== t) {
        let best = null, bd = Infinity;
        for (let c = 0; c < cells.length; c++) {
          if (cells[c] !== t) continue;
          const x = c % GW, y = Math.floor(c / GW);
          const d = (x - mx) * (x - mx) + (y - my) * (y - my);
          if (d < bd) { bd = d; best = [x, y]; }
        }
        mx = best[0]; my = best[1];
      }
      centroid.push([(mx + 0.5) * CELL, (my + 0.5) * CELL]);
    }

    // 4. sea lanes so every realm is reachable
    const lanes = [];
    for (;;) {
      const comp = components(nb);
      if (comp.count === 1) break;
      // link the smallest component to its nearest realm elsewhere
      const sizes = new Array(comp.count).fill(0);
      for (const c of comp.of) sizes[c]++;
      let small = 0;
      for (let c = 1; c < comp.count; c++) if (sizes[c] < sizes[small]) small = c;
      let best = null, bd = Infinity;
      for (let a = 0; a < N; a++) {
        if (comp.of[a] !== small) continue;
        for (let b = 0; b < N; b++) {
          if (comp.of[b] === small) continue;
          const d = Math.hypot(centroid[a][0] - centroid[b][0], centroid[a][1] - centroid[b][1]);
          if (d < bd) { bd = d; best = [a, b]; }
        }
      }
      nb[best[0]].push(best[1]); nb[best[1]].push(best[0]);
      lanes.push(best);
    }
    for (const list of nb) list.sort((a, b) => a - b);

    // 5. continents grown from spread-out starts
    const K = Math.max(5, Math.min(9, Math.round(N / 6)));
    const starts = [Math.floor(rand() * N)];
    while (starts.length < K) {
      let far = -1, fd = -1;
      for (let t = 0; t < N; t++) {
        let d = Infinity;
        for (const s0 of starts) d = Math.min(d, Math.hypot(centroid[t][0] - centroid[s0][0], centroid[t][1] - centroid[s0][1]));
        if (d > fd) { fd = d; far = t; }
      }
      starts.push(far);
    }
    const contOf = new Int32Array(N).fill(-1);
    const fronts = starts.map((s0, k) => { contOf[s0] = k; return [s0]; });
    let left = N - K;
    while (left > 0) {
      const k = Math.floor(rand() * K);         // a random continent grows by one realm
      const cand = [];
      for (const t of fronts[k]) for (const u of nb[t]) if (contOf[u] < 0 && !isLane(lanes, t, u)) cand.push(u);
      if (!cand.length) {
        if (fronts.every((f, kk) => !f.some((t) => nb[t].some((u) => contOf[u] < 0 && !isLane(lanes, t, u))))) {
          // only reachable across sea lanes: let those join too
          for (let t = 0; t < N; t++) {
            if (contOf[t] >= 0) continue;
            const u = nb[t].find((x) => contOf[x] >= 0);
            if (u !== undefined) { contOf[t] = contOf[u]; fronts[contOf[u]].push(t); left--; }
          }
        }
        continue;
      }
      const u = cand[Math.floor(rand() * cand.length)];
      contOf[u] = k; fronts[k].push(u); left--;
    }
    // continents under 3 realms join the neighbour they share most links with
    for (let pass = 0; pass < K; pass++) {
      const size = new Array(K).fill(0);
      for (let t = 0; t < N; t++) size[contOf[t]]++;
      const k = size.findIndex((v) => v > 0 && v < 3);
      if (k < 0) break;
      const links = new Array(K).fill(0);
      for (let t = 0; t < N; t++) if (contOf[t] === k) for (const u of nb[t]) if (contOf[u] !== k) links[contOf[u]]++;
      let to = -1;
      for (let j = 0; j < K; j++) if (links[j] > 0 && (to < 0 || links[j] > links[to])) to = j;
      if (to < 0) break;
      for (let t = 0; t < N; t++) if (contOf[t] === k) contOf[t] = to;
    }
    // Bonus: about half a troop per realm plus a fifth per border link (the
    // classic 3x3 blocks come out at 2 to 6 the same way).
    const used = new Set();
    const continents = [];
    for (let k = 0; k < K; k++) {
      const tiles = [];
      for (let t = 0; t < N; t++) if (contOf[t] === k) tiles.push(t);
      if (!tiles.length) continue;
      let links = 0;
      for (const t of tiles) for (const u of nb[t]) if (contOf[u] !== k) links++;
      let name;
      do { name = SYL1[Math.floor(rand() * SYL1.length)] + SYL2[Math.floor(rand() * SYL2.length)]; } while (used.has(name));
      used.add(name);
      continents.push({ name: name, color: CONT_COLORS[continents.length % CONT_COLORS.length], tiles: tiles,
        bonus: Math.max(2, Math.round(tiles.length * 0.45 + links * 0.2)) });
    }
    for (let i = 0; i < continents.length; i++) for (const t of continents[i].tiles) contOf[t] = i;

    // sides: neighbours, plus one open side for a coast
    const sides = [];
    const tiles = [];
    for (let t = 0; t < N; t++) {
      tiles.push(t);
      sides.push(coast[t] ? nb[t].concat(-1) : nb[t].slice());
    }
    // Realm names from their own random stream, so names never change the map.
    const nrand = Game.mulberry32((s ^ 0x5bd1e995) >>> 0);
    const names = [];
    for (let t = 0; t < N; t++) {
      let name;
      do { name = PRE[Math.floor(nrand() * PRE.length)] + POST[Math.floor(nrand() * POST.length)]; } while (used.has(name));
      used.add(name);
      names.push(name);
    }
    const valid = new Uint8Array(N).fill(1);
    const map = Game.finishMap({
      name: 'wilds', size: N, tiles: tiles, valid: valid, sides: sides,
      continents: continents, grid: false, noSpace: true,
    });
    map.names = names;
    map.wilds = {
      W: W, H: H, CELL: CELL, GW: GW, GH: GH, cells: cells, height: height,
      centroid: centroid, lanes: lanes, coast: coast, contOf: Array.from(contOf),
    };
    return map;
  }

  function isLane(lanes, a, b) {
    for (const l of lanes) if ((l[0] === a && l[1] === b) || (l[0] === b && l[1] === a)) return true;
    return false;
  }

  function assign(land, pts) {
    const label = new Int16Array(GW * GH).fill(-1);
    for (let y = 0; y < GH; y++) {
      for (let x = 0; x < GW; x++) {
        if (!land[y * GW + x]) continue;
        let best = -1, bd = Infinity;
        for (let i = 0; i < pts.length; i++) {
          const dx = pts[i].x - x, dy = pts[i].y - y;
          const d = dx * dx + dy * dy;
          if (d < bd) { bd = d; best = i; }
        }
        label[y * GW + x] = best;
      }
    }
    return label;
  }

  function areas(label, n) {
    const a = new Int32Array(n);
    for (const l of label) if (l >= 0) a[l]++;
    return a;
  }

  function components(nb) {
    const of = new Int32Array(nb.length).fill(-1);
    let count = 0;
    for (let s = 0; s < nb.length; s++) {
      if (of[s] >= 0) continue;
      const stack = [s];
      of[s] = count;
      while (stack.length) {
        const t = stack.pop();
        for (const u of nb[t]) if (of[u] < 0) { of[u] = count; stack.push(u); }
      }
      count++;
    }
    return { of: of, count: count };
  }

  // Number of connected groups among the regions that are not peaks.
  function componentCount(adj, peak) {
    const seen = new Uint8Array(adj.length);
    let count = 0;
    for (let s0 = 0; s0 < adj.length; s0++) {
      if (seen[s0] || peak[s0]) continue;
      count++;
      const stack = [s0];
      seen[s0] = 1;
      while (stack.length) {
        const t = stack.pop();
        for (const u of adj[t]) if (!seen[u] && !peak[u]) { seen[u] = 1; stack.push(u); }
      }
    }
    return count;
  }

  const NineMapGen = { generate: generate, W: W, H: H, CELL: CELL, WATER: WATER, PEAK: PEAK };
  if (typeof window !== 'undefined') root.NineMapGen = NineMapGen;
  if (typeof module !== 'undefined' && module.exports) module.exports = NineMapGen;
})(typeof window !== 'undefined' ? window : globalThis);

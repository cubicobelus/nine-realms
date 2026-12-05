/* Nine Realms: Wilds - the board for organic maps (wilds.html). Load after
 * game.js and mapgen.js and before ui.js: it sets window.NineBoard, which
 * ui.js uses in place of the classic grid. Drawing only; rules stay in game.js.
 *
 * Layers: terrain (made once from the map's height field), owner colours,
 * borders (realm, continent, coast), sea lanes, then a troop badge per realm.
 */
(function () {
  'use strict';

  const Game = window.NineGame, MG = window.NineMapGen;
  const NATION_RGB = [[214, 66, 58], [64, 112, 220], [236, 148, 38], [56, 158, 72]];
  const NATION_HEX = ['#d6423a', '#4070dc', '#ec9426', '#389e48'];

  let map = null, W = 0, H = 0, GW = 0, GH = 0, CELL = 2;
  let canvas = null, ctx = null, terrain = null, tint = null, tintCtx = null, tintImg = null;
  let segs = null;                // { realm: Path2D, cont: Path2D, coast: Path2D }
  let last = { g: null, hl: { src: null, targets: [], pendingTo: null } };
  let hoverCont = -1;

  // Island sizes: ?size=s|m|l in the address (default m).
  const SIZES = {
    s: { label: 'Small', realms: 30, badge: 14, font: 14 },
    m: { label: 'Medium', realms: 46, badge: 12, font: 13 },
    l: { label: 'Large', realms: 62, badge: 10, font: 11 },
  };
  const sizeKey = (function () {
    const v = new URLSearchParams(location.search).get('size');
    return SIZES[v] ? v : 'm';
  })();
  const SZ = SIZES[sizeKey];

  function lerp(a, b, t) { return a + (b - a) * t; }
  function mix(c1, c2, t) { return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)]; }

  // Cell distance from the cells where start(c) is true (4-neighbour steps,
  // stops growing past `max`; cells further away stay -1).
  function bfs(start, max) {
    const dist = new Int16Array(GW * GH).fill(-1);
    const q = [];
    for (let c = 0; c < GW * GH; c++) if (start(c)) { dist[c] = 0; q.push(c); }
    for (let i = 0; i < q.length; i++) {
      const c = q[i], x = c % GW, y = (c / GW) | 0;
      if (dist[c] >= max) continue;
      const nb = [x > 0 ? c - 1 : -1, x + 1 < GW ? c + 1 : -1, y > 0 ? c - GW : -1, y + 1 < GH ? c + GW : -1];
      for (const d of nb) if (d >= 0 && dist[d] < 0) { dist[d] = dist[c] + 1; q.push(d); }
    }
    return dist;
  }

  // ---- terrain (once per map) ---------------------------------------------
  function buildTerrain() {
    const w = map.wilds, cells = w.cells, h = w.height;
    // distance (in cells) from land, for water depth
    const dist = new Int16Array(GW * GH).fill(-1);
    const q = [];
    for (let c = 0; c < cells.length; c++) if (cells[c] !== MG.WATER) { dist[c] = 0; q.push(c); }
    for (let i = 0; i < q.length; i++) {
      const c = q[i], x = c % GW, y = (c / GW) | 0;
      const nb = [x > 0 ? c - 1 : -1, x + 1 < GW ? c + 1 : -1, y > 0 ? c - GW : -1, y + 1 < GH ? c + GW : -1];
      for (const d of nb) if (d >= 0 && dist[d] < 0) { dist[d] = dist[c] + 1; q.push(d); }
    }
    // distance (in cells) inside the peak areas, from their edge
    const pdist = bfs((c) => cells[c] !== MG.PEAK, 99);
    // distance from the peaks, for brown foothills around them
    const fdist = bfs((c) => cells[c] === MG.PEAK, 6);
    const off = document.createElement('canvas');
    off.width = GW; off.height = GH;
    const octx = off.getContext('2d');
    const img = octx.createImageData(GW, GH);
    const shallow = [150, 204, 216], deep = [34, 92, 138];
    const low = [196, 212, 146], mid = [160, 184, 112], high = [140, 140, 98];
    const rock = [118, 106, 92], scree = [146, 132, 110], foot = [168, 150, 112];
    const sand = [228, 214, 164];
    for (let y = 0; y < GH; y++) {
      for (let x = 0; x < GW; x++) {
        const c = y * GW + x;
        const t = cells[c];
        let col;
        if (t === MG.WATER) {
          const d = Math.min(1, dist[c] / 22);
          col = mix(shallow, deep, Math.pow(d, 0.7));
          const wave = Math.sin(x * 0.9 + y * 0.35 + h[c] * 30) * 4;
          col = [col[0] + wave, col[1] + wave, col[2] + wave];
        } else {
          const hv = h[c];
          const e = Math.max(0, Math.min(1, (hv - 0.42) / 0.38));
          col = e < 0.5 ? mix(low, mid, e * 2) : mix(mid, high, (e - 0.5) * 2);
          if (t === MG.PEAK) {
            const speck = ((x * 73856093) ^ (y * 19349663)) & 15;
            col = mix(scree, rock, Math.min(1, pdist[c] / 6)).map((v) => v + speck - 7);
          } else if (fdist[c] > 0) {
            col = mix(col, foot, 0.45 * (1 - fdist[c] / 7));
          }
          // hillshade, light from the top left
          const hx = h[Math.min(cells.length - 1, c + GW + 1)] - h[Math.max(0, c - GW - 1)];
          const shade = Math.max(-0.25, Math.min(0.25, -hx * (t === MG.PEAK ? 12 : 6)));
          col = col.map((v) => v * (1 + shade));
          const shore = (x > 0 && cells[c - 1] === MG.WATER) || (x + 1 < GW && cells[c + 1] === MG.WATER) ||
            (y > 0 && cells[c - GW] === MG.WATER) || (y + 1 < GH && cells[c + GW] === MG.WATER);
          if (shore && t !== MG.PEAK) col = mix(col, sand, 0.55);
        }
        const o = c * 4;
        img.data[o] = col[0]; img.data[o + 1] = col[1]; img.data[o + 2] = col[2]; img.data[o + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);
    terrain = off;

    w.pdist = pdist;
    buildMountains();
  }

  // ---- mountains: shaded peaks with snow caps, drawn once on their own layer --
  function buildMountains() {
    const w = map.wilds, cells = w.cells, pdist = w.pdist;
    const rand = Game.mulberry32(((map.seed || 1) ^ 0x2c1b3c6d) >>> 0);
    const spots = [];
    const step = 7;
    for (let y = 2; y < GH; y += step) {
      for (let x = 2 + (Math.floor(y / step) % 2) * 3; x < GW; x += step) {
        const jx = Math.min(GW - 1, Math.max(0, Math.round(x + (rand() - 0.5) * step * 0.8)));
        const jy = Math.min(GH - 1, Math.max(0, Math.round(y + (rand() - 0.5) * step * 0.8)));
        const c = jy * GW + jx;
        if (cells[c] !== MG.PEAK || pdist[c] < 3) continue;
        // bigger peaks deeper inside the range, kept clear of its edge
        const size = Math.min(17, 5 + pdist[c] * 1.6, pdist[c] * CELL * 1.1) * (0.8 + rand() * 0.35);
        spots.push({ x: (jx + 0.5) * CELL, y: (jy + 0.5) * CELL + size * 0.25, s: size, lean: (rand() - 0.5) * 0.5 });
      }
    }
    spots.sort((a, b) => a.y - b.y);              // back to front
    const layer = document.createElement('canvas');
    layer.width = canvas.width; layer.height = canvas.height;
    const m = layer.getContext('2d');
    m.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
    m.lineJoin = 'round';
    for (const p of spots) {
      const half = p.s, tall = p.s * 1.45;
      const ax = p.x + p.lean * half, ay = p.y - tall;          // apex
      const lx = p.x - half, rx = p.x + half, by = p.y;
      const midx = ax + (p.x - ax) * 0.15;                      // foot of the ridge
      // soft shadow on the ground
      m.fillStyle = 'rgba(40, 30, 20, 0.22)';
      m.beginPath(); m.ellipse(p.x + half * 0.35, by + 1, half * 1.05, half * 0.28, 0, 0, Math.PI * 2); m.fill();
      // lit face (left) and shadow face (right)
      m.fillStyle = '#bcae98';
      m.beginPath(); m.moveTo(lx, by); m.lineTo(ax, ay); m.lineTo(midx, by); m.closePath(); m.fill();
      m.fillStyle = '#75675a';
      m.beginPath(); m.moveTo(midx, by); m.lineTo(ax, ay); m.lineTo(rx, by); m.closePath(); m.fill();
      // snow cap with a jagged lower edge
      const cap = 0.38;
      const cl = [ax + (lx - ax) * cap, ay + (by - ay) * cap];
      const cr = [ax + (rx - ax) * cap, ay + (by - ay) * cap];
      const cm = [ax + (midx - ax) * cap * 1.25, ay + (by - ay) * cap * 1.25];
      m.fillStyle = '#fbfbf8';
      m.beginPath(); m.moveTo(ax, ay); m.lineTo(cl[0], cl[1]);
      m.lineTo((cl[0] + cm[0]) / 2, cl[1] - tall * 0.06); m.lineTo(cm[0], cm[1]); m.closePath(); m.fill();
      m.fillStyle = '#d3dbe4';
      m.beginPath(); m.moveTo(ax, ay); m.lineTo(cm[0], cm[1]);
      m.lineTo((cm[0] + cr[0]) / 2, cr[1] - tall * 0.05); m.lineTo(cr[0], cr[1]); m.closePath(); m.fill();
      // outline and ridge
      m.strokeStyle = 'rgba(52, 42, 34, 0.85)'; m.lineWidth = 1;
      m.beginPath(); m.moveTo(lx, by); m.lineTo(ax, ay); m.lineTo(rx, by); m.stroke();
      m.strokeStyle = 'rgba(52, 42, 34, 0.45)';
      m.beginPath(); m.moveTo(ax, ay); m.lineTo(midx, by); m.stroke();
    }
    w.mountains = layer;
  }

  // ---- border paths (once per map) ------------------------------------------
  function buildBorders() {
    const w = map.wilds, cells = w.cells, contOf = w.contOf;
    const realm = new Path2D(), cont = new Path2D(), coast = new Path2D();
    const land = (t) => t !== MG.WATER;
    function edge(path, x1, y1, x2, y2) { path.moveTo(x1 * CELL, y1 * CELL); path.lineTo(x2 * CELL, y2 * CELL); }
    for (let y = 0; y < GH; y++) {
      for (let x = 0; x < GW; x++) {
        const a = cells[y * GW + x];
        const pairs = [];
        if (x + 1 < GW) pairs.push([cells[y * GW + x + 1], x + 1, y, x + 1, y + 1]);
        if (y + 1 < GH) pairs.push([cells[(y + 1) * GW + x], x, y + 1, x + 1, y + 1]);
        for (const [b, x1, y1, x2, y2] of pairs) {
          if (a === b) continue;
          if (land(a) !== land(b)) edge(coast, x1, y1, x2, y2);
          else if (a >= 0 && b >= 0) {
            if (contOf[a] !== contOf[b]) edge(cont, x1, y1, x2, y2); else edge(realm, x1, y1, x2, y2);
          } else if (land(a) && land(b)) edge(cont, x1, y1, x2, y2);   // realm against a peak
        }
      }
    }
    // one outline per continent, for the glow when a nation holds it whole
    const outline = map.continents.map(() => new Path2D());
    const kOf = (t) => (t >= 0 ? contOf[t] : -1);
    for (let y = 0; y < GH; y++) {
      for (let x = 0; x < GW; x++) {
        const ka = kOf(cells[y * GW + x]);
        const right = x + 1 < GW ? kOf(cells[y * GW + x + 1]) : -1;
        const down = y + 1 < GH ? kOf(cells[(y + 1) * GW + x]) : -1;
        if (ka !== right) {
          if (ka >= 0) edge(outline[ka], x + 1, y, x + 1, y + 1);
          if (right >= 0) edge(outline[right], x + 1, y, x + 1, y + 1);
        }
        if (ka !== down) {
          if (ka >= 0) edge(outline[ka], x, y + 1, x + 1, y + 1);
          if (down >= 0) edge(outline[down], x, y + 1, x + 1, y + 1);
        }
      }
    }
    segs = { realm: realm, cont: cont, coast: coast, outline: outline };
  }

  // ---- drawing ---------------------------------------------------------------
  function draw(g, _map, hl) {
    last = { g: g, hl: hl };
    const w = map.wilds, cells = w.cells;
    ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(terrain, 0, 0, W, H);

    // owner colours (and highlights) as a soft tint over the terrain
    const targets = new Set(hl.targets);
    const contTiles = hoverCont >= 0 ? new Set(map.continents[hoverCont].tiles) : null;
    const heldBy = map.continents.map(() => -1);       // nation holding each continent whole
    if (g) for (let n = 0; n < 4; n++) for (const c of Game.ownedContinents(g, n)) heldBy[map.continents.indexOf(c)] = n;
    const d = tintImg.data;
    for (let c = 0; c < cells.length; c++) {
      const t = cells[c], o = c * 4;
      if (t < 0) { d[o + 3] = 0; continue; }
      let own = g ? g.owner[t] : -1;
      if (hl.pendingTo === t) own = g.pendingConquest.attacker;
      let rgb = own >= 0 ? NATION_RGB[own] : [250, 246, 232];
      let a = own >= 0 ? 150 : 60;
      if (targets.has(t)) { rgb = mix(rgb, [255, 255, 255], 0.45); a = 205; }
      if (t === hl.src) { rgb = mix(rgb, [20, 20, 20], 0.45); a = 220; }
      if (contTiles && contTiles.has(t)) { rgb = mix(rgb, [255, 240, 170], 0.5); a = Math.max(a, 190); }
      else if (own >= 0 && heldBy[w.contOf[t]] === own) a = Math.max(a, 190);   // held continents read stronger
      d[o] = rgb[0]; d[o + 1] = rgb[1]; d[o + 2] = rgb[2]; d[o + 3] = a;
    }
    tintCtx.putImageData(tintImg, 0, 0);
    ctx.drawImage(tint, 0, 0, W, H);

    // mountains (pre-drawn layer)
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(w.mountains, 0, 0);
    ctx.restore();

    // borders
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(40, 30, 22, 0.45)'; ctx.lineWidth = 1; ctx.stroke(segs.realm);
    ctx.strokeStyle = 'rgba(32, 24, 18, 0.9)'; ctx.lineWidth = 2.6; ctx.stroke(segs.cont);
    ctx.strokeStyle = 'rgba(28, 50, 70, 0.85)'; ctx.lineWidth = 1.6; ctx.stroke(segs.coast);

    // a continent held whole glows in its owner's colour
    for (let k = 0; k < heldBy.length; k++) {
      const n = heldBy[k];
      if (n < 0) continue;
      const path = segs.outline[k];
      ctx.save();
      ctx.shadowColor = NATION_HEX[n];
      ctx.strokeStyle = NATION_HEX[n];
      ctx.lineWidth = 5;
      ctx.shadowBlur = 18; ctx.stroke(path);
      ctx.shadowBlur = 8; ctx.stroke(path);
      ctx.restore();
      ctx.strokeStyle = 'rgba(255, 255, 240, 0.85)';
      ctx.lineWidth = 1.3;
      ctx.stroke(path);
    }

    // sea lanes
    ctx.save();
    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = 'rgba(255, 250, 230, 0.9)'; ctx.lineWidth = 2;
    for (const [a, b] of w.lanes) {
      ctx.beginPath(); ctx.moveTo(w.centroid[a][0], w.centroid[a][1]); ctx.lineTo(w.centroid[b][0], w.centroid[b][1]); ctx.stroke();
    }
    ctx.restore();

    // troop badges
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = 'bold ' + SZ.font + 'px "Courier New", Courier, monospace';
    for (const t of map.tiles) {
      const [x, y] = w.centroid[t];
      let own = g ? g.owner[t] : -1;
      if (hl.pendingTo === t) own = g.pendingConquest.attacker;
      ctx.beginPath(); ctx.arc(x, y, SZ.badge, 0, Math.PI * 2);
      ctx.fillStyle = own >= 0 ? NATION_HEX[own] : 'rgba(255, 252, 240, 0.85)';
      ctx.fill();
      ctx.lineWidth = t === hl.src ? 4 : targets.has(t) ? 3 : 1.5;
      ctx.strokeStyle = t === hl.src ? '#111' : targets.has(t) ? '#fff' : 'rgba(20, 20, 20, 0.8)';
      ctx.stroke();
      if (g && own >= 0) {
        ctx.fillStyle = '#fff';
        ctx.fillText(String(g.troops[t]), x, y + 1);
      }
    }

    // while attacking: the odds of taking each target, under its badge
    if (g && g.phase === 'attackTo' && hl.src !== null && window.NineBots) {
      ctx.font = 'bold 11px "Courier New", Courier, monospace';
      for (const t of hl.targets) {
        const p = window.NineBots.attackWinProbability(g.troops[hl.src], g.troops[t]);
        const label = Math.round(p * 100) + '%';
        const [x, y] = w.centroid[t];
        const bw = ctx.measureText(label).width + 8, by = y + SZ.badge + 3;
        ctx.fillStyle = p >= 0.6 ? '#145c22' : p >= 0.4 ? '#7a5a00' : '#8c1414';
        ctx.fillRect(x - bw / 2, by, bw, 14);
        ctx.fillStyle = '#fff';
        ctx.fillText(label, x, by + 7.5);
      }
    }
  }

  function redraw() { if (map) draw(last.g, map, last.hl); }

  function tileAt(ev) {
    const r = canvas.getBoundingClientRect();
    const x = (ev.clientX - r.left) / r.width * W, y = (ev.clientY - r.top) / r.height * H;
    const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
    if (cx < 0 || cy < 0 || cx >= GW || cy >= GH) return -1;
    return map.wilds.cells[cy * GW + cx];
  }

  window.NineBoard = {
    makeMap: function (seed) {
      map = MG.generate(seed, { realms: SZ.realms });
      const w = map.wilds;
      W = w.W; H = w.H; GW = w.GW; GH = w.GH; CELL = w.CELL;
      return map;
    },
    init: function (root, onTile, onHover) {
      root.classList.add('wilds');
      canvas = document.createElement('canvas');
      const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1)) * 2;
      canvas.width = W * dpr; canvas.height = H * dpr;
      canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
      root.appendChild(canvas);
      ctx = canvas.getContext('2d');
      tint = document.createElement('canvas');
      tint.width = GW; tint.height = GH;
      tintCtx = tint.getContext('2d');
      tintImg = tintCtx.createImageData(GW, GH);
      buildTerrain();
      buildBorders();
      canvas.addEventListener('click', function (ev) {
        const t = tileAt(ev);
        if (t >= 0) onTile(t, ev);
      });
      canvas.addEventListener('mousemove', function (ev) {
        const t = tileAt(ev);
        canvas.style.cursor = t >= 0 ? 'pointer' : 'default';
        if (t < 0) { if (onHover) onHover(-1, ev, ''); return; }
        const c = map.continents[map.wilds.contOf[t]];
        if (onHover) onHover(t, ev, map.names[t] + ' in ' + c.name + ' (+' + c.bonus + ')');
      });
      canvas.addEventListener('mouseleave', function (ev) { if (onHover) onHover(-1, ev, ''); });
      draw(null, map, last.hl);
    },
    draw: draw,
    sizes: SIZES,
    pointOf: function (t) { return map.wilds.centroid[t]; },
    size: sizeKey,
    legend: function (root, g, _map, ownerOf) {
      const title = document.createElement('div');
      title.className = 'title';
      title.textContent = 'Continents';
      root.appendChild(title);
      map.continents.forEach(function (c, i) {
        const row = document.createElement('div');
        row.className = 'crow';
        const own = ownerOf[c.name];
        const sw = document.createElement('span');
        sw.className = 'sw';
        sw.style.background = own === undefined ? '#fff' : NATION_HEX[own];
        row.appendChild(sw);
        const txt = document.createElement('span');
        txt.textContent = c.name + ' +' + c.bonus + ' (' + c.tiles.length + ')';
        row.appendChild(txt);
        row.addEventListener('mouseenter', function () { hoverCont = i; redraw(); });
        row.addEventListener('mouseleave', function () { hoverCont = -1; redraw(); });
        root.appendChild(row);
      });
    },
  };
})();

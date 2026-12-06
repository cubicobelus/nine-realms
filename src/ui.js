/* Nine Realms - drawing and input only. All rules live in game.js. */
(function () {
  'use strict';

  const Game = window.NineGame;
  const T = 56;                                   // tile size on the 1120x840 stage
  const NATION_TEXT = ['#d62d2d', '#2d55d6', '#d98200', '#2a9a3a'];
  const NATION_CSS = ['red', 'blue', 'orange', 'green'];
  const MODES = [
    ['Easy', 'easy', '#d9f2d9'], ['Medium', 'medium', '#fdf0cd'],
    ['Hard', 'hard', '#f7d6d6'], ['Expert', 'expert', '#e8d6f7'],
    ['Auto: 4 bots', 'auto', '#dfe6f0'],
  ];
  const MIXED = ['Mixed (random levels)', 'mixed', '#d6eef0'];

  // The Wilds page (body.wilds-page) gets the compact look: one short
  // instruction line, small cards, a short move feed. Classic is unchanged.
  const SLEEK = document.body.classList.contains('wilds-page');

  const $ = (id) => document.getElementById(id);
  const stage = $('stage'), statusEl = $('status'), boardEl = $('board');
  const nationsEl = $('nations'), legendEl = $('legend'), modesEl = $('modes');
  let creditEl = null;
  const barEl = $('bar'), seedEl = $('seed'), roundEl = $('round');

  // ---- seed ---------------------------------------------------------------
  function readSeed() {
    const raw = new URLSearchParams(location.search).get('seed');
    if (raw !== null && /^\d+$/.test(raw)) return Number(raw) >>> 0;
    return Math.floor(Math.random() * 4294967296);
  }
  const seed = readSeed();
  seedEl.textContent = 'seed ' + seed;

  // ---- state --------------------------------------------------------------
  let g = null;                  // null until a mode is picked
  let paused = false;
  let delayMs = 350;
  let timer = null;

  // ---- fit the stage into the window -------------------------------------
  // Landscape: the 1120 x 840 stage scaled to fit. Portrait (phones): a
  // 620 px wide stage, board on top and the panel underneath, scaled to the
  // screen width; the page scrolls if it is taller than the screen.
  // The real screen size: on phones the page can report the wide stage's
  // width instead, so take the smallest of what the browser says.
  function screenSize() {
    const vv = window.visualViewport;
    const w = Math.min(window.innerWidth, document.documentElement.clientWidth || 1e9,
      (window.screen && screen.width) || 1e9, vv ? vv.width * vv.scale : 1e9);
    const h = Math.min(window.innerHeight, (window.screen && screen.height) || 1e9, vv ? vv.height * vv.scale : 1e9);
    return { w: w, h: h };
  }
  function fit() {
    const scr = screenSize();
    const portrait = scr.w < 820 && scr.h > scr.w;
    document.body.classList.toggle('portrait', portrait);
    if (portrait) {
      const s = Math.min(scr.w / 620, 1);
      stage.style.transform = 'scale(' + s + ')';
      stage.style.left = Math.max(0, (scr.w - 620 * s) / 2) + 'px';
      stage.style.top = '0px';
      document.body.style.height = Math.ceil(stage.offsetHeight * s) + 'px';
      return;
    }
    document.body.style.height = '';
    const s = Math.min(scr.w / 1120, scr.h / 840, 1);
    stage.style.transform = 'scale(' + s + ')';
    stage.style.left = Math.max(0, (scr.w - 1120 * s) / 2) + 'px';
    stage.style.top = Math.max(0, (scr.h - 840 * s) / 2) + 'px';
  }
  window.addEventListener('resize', fit);
  fit();

  // ---- board ---------------------------------------------------------------
  function el(tag, cls, parent) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (parent) parent.appendChild(e);
    return e;
  }
  function place(e, x, y) { e.style.left = x + 'px'; e.style.top = y + 'px'; }

  /* A board draws the map and reports clicks. The classic page uses the grid
   * board below; another page can set window.NineBoard first (wilds-board.js).
   *   makeMap(seed)                     the map for createGame (null = classic grid)
   *   init(boardEl, onTile)             build the board; onTile(id) on a click
   *   draw(g, map, hl)                  hl = { src, targets, pendingTo }
   *   legend(legendEl, g, map, ownerOf) the continents key in the side panel */
  function classicBoard() {
    const tileEls = {};
    let hlLayer = null;
    return {
      makeMap: function () { return null; },
      pointOf: function (id) { return [(id % 10) * T + T / 2, (10 - Math.floor(id / 10)) * T + T / 2]; },
      init: function (root, onTile, onHover) {
        for (let i = 1; i <= 9; i++) {
          const left = el('div', 'axis', root);          // 10, 20, ... 90
          place(left, 0, (10 - i) * T);
          left.textContent = String(i * 10);
          const top = el('div', 'axis', root);           // 01 ... 09
          place(top, i * T, 0);
          top.textContent = '0' + i;
        }
        for (const id of Game.ALL_TILES) {
          const e = el('div', 'tile blank', root);
          place(e, (id % 10) * T, (10 - Math.floor(id / 10)) * T);
          e.dataset.id = String(id);
          tileEls[id] = e;
        }
        const contLayer = el('div', '', root);
        for (const c of Game.CONTINENTS) {
          const e = el('div', 'cont', contLayer);
          place(e, T * (1 + 3 * c.colBlock), T * (1 + 3 * (2 - c.rowBlock)));
          e.style.borderColor = c.color;
        }
        hlLayer = el('div', '', root);
        root.addEventListener('click', function (ev) {
          const t = ev.target.closest('.tile');
          if (t) onTile(Number(t.dataset.id), ev);
        });
        root.addEventListener('mousemove', function (ev) {
          const t = ev.target.closest('.tile');
          if (t) onHover(Number(t.dataset.id), ev, 'Tile ' + t.dataset.id);
          else onHover(-1, ev, '');
        });
        root.addEventListener('mouseleave', function (ev) { onHover(-1, ev, ''); });
      },
      draw: function (g, map, hl) {
        hlLayer.textContent = '';
        for (const id of Game.ALL_TILES) {
          const e = tileEls[id];
          if (!g) { e.className = 'tile blank'; e.textContent = ''; continue; }
          let o = g.owner[id];
          if (hl.pendingTo === id) o = g.pendingConquest.attacker;
          let cls = 'tile ' + (o >= 0 ? 'r' + o : 'space');
          if (id === hl.src) cls += ' src';
          e.className = cls;
          e.textContent = o >= 0 ? String(g.troops[id]) : '';
        }
        for (const id of hl.targets) {
          const h = el('div', 'hl', hlLayer);
          place(h, (id % 10) * T, (10 - Math.floor(id / 10)) * T);
          if (g && g.phase === 'attackTo' && hl.src !== null && window.NineBots) {
            el('span', 'odds', h).textContent =
              Math.round(window.NineBots.attackWinProbability(g.troops[hl.src], g.troops[id]) * 100) + '%';
          }
        }
      },
      legend: function (root, g, map, ownerOf) {
        el('div', 'title', root).textContent = 'Continents';
        const grid = el('div', 'grid', root);
        for (const c of Game.CONTINENTS) {
          const cell = el('div', 'cell', grid);
          place(cell, c.colBlock * 50, (2 - c.rowBlock) * 50);
          cell.style.borderColor = c.color;
          cell.title = c.name;
          const own = ownerOf[c.name];
          cell.style.background = own === undefined ? '#fff' : NATION_CSS[own];
          cell.style.color = own === undefined ? '#000' : '#fff';
          cell.textContent = '+' + c.bonus;
        }
      },
    };
  }

  const board = window.NineBoard || classicBoard();
  const map = board.makeMap(seed);
  board.init(boardEl, function (id, ev) {
    if (!g || g.auto || play || handoff !== null) return;
    const before = g.events[g.events.length - 1];
    Game.clickTile(g, id, { shift: !!(ev && ev.shiftKey) || allMode });
    const evs = g.events.slice(g.events.indexOf(before) + 1);
    for (const e of evs) if (e.type === 'attack') battlePop(e);
    render();
    showHint(lastHover.id, lastHover.ev, lastHover.label);
  }, showHint);

  // ---- hover hint: what a tile is, and the odds of taking it ---------------
  const hintEl = el('div', '', document.body);
  hintEl.id = 'hint';
  const lastHover = { id: -1, ev: null, label: '' };
  function showHint(id, ev, label) {
    lastHover.id = id; lastHover.ev = ev; lastHover.label = label;
    if (id < 0 || !ev || play) { hintEl.style.display = 'none'; return; }
    const lines = [SLEEK ? label.split(' in ')[0] : label];
    if (g && g.owner[id] >= 0) {
      lines[0] += SLEEK ? '  ' + Game.NAMES[g.owner[id]] + ' ' + g.troops[id]
        : ': ' + Game.NAMES[g.owner[id]] + ', ' + g.troops[id] + ' troops';
    }
    if (g && g.phase === 'attackTo' && g.sel !== null && g.owner[id] >= 1 && Game.adjacent(g, g.sel, id)) {
      const p = window.NineBots.attackWinProbability(g.troops[g.sel], g.troops[id]);
      lines.push(SLEEK ? Math.round(p * 100) + '% to win'
        : Math.round(p * 100) + '% to take it (' + g.troops[g.sel] + ' vs ' + g.troops[id] + ')');
    }
    hintEl.textContent = '';
    lines.forEach(function (l, i) { el('div', i ? 'odds' : '', hintEl).textContent = l; });
    hintEl.style.display = 'block';
    hintEl.style.left = (ev.clientX + 16) + 'px';
    hintEl.style.top = (ev.clientY + 14) + 'px';
  }

  // ---- buttons ------------------------------------------------------------
  function makeButton(label, bg, width, handler, cls, key) {
    const b = el('button', cls || '');
    b.textContent = label;
    if (SLEEK && key) el('span', 'key', b).textContent = key;
    b.style.background = bg;
    if (width) b.style.width = width + 'px';
    if (handler) b.addEventListener('click', function () { handler(); render(); });
    return b;
  }

  // A new game (and, on Wilds, a new island) keeps the chosen island size.
  function newGame(size) {
    const s = size || board.size;
    location.href = location.href.split('#')[0].split('?')[0] + (s && s !== 'm' ? '?size=' + s : '');
  }

  // ---- save and resume --------------------------------------------------------
  // One saved game per page, kept in this browser, written on the human's turn.
  const SAVE_KEY = 'nineRealms.save.' + (SLEEK ? 'wilds' : 'classic');
  function readSave() {
    try { const s = JSON.parse(localStorage.getItem(SAVE_KEY)); return s && s.v === 1 ? s : null; } catch (e) { return null; }
  }
  function writeSave() {
    if (!g || g.auto || play) return;
    try {
      if (g.over) { localStorage.removeItem(SAVE_KEY); return; }
      const s = Game.saveState(g);
      if (s) { s.size = board.size || ''; localStorage.setItem(SAVE_KEY, JSON.stringify(s)); }
    } catch (e) { /* storage full or blocked: play on without saving */ }
  }
  const DEBUG = new URLSearchParams(location.search).has('debug');
  function logFn(m) { if (DEBUG) console.log(m); }
  function resumeGame() {
    const s = readSave();
    if (!s) return;
    if (s.seed !== seed || (s.size || '') !== (board.size || '')) {
      // the saved game is on another map: reload the page on that map
      location.href = location.href.split('#')[0].split('?')[0] + '?seed=' + s.seed +
        (s.size && s.size !== 'm' ? '&size=' + s.size : '') + '&resume=1';
      return;
    }
    g = Game.loadState(s, { map: map || undefined, log: logFn });
    render();
  }
  const LEVEL_NAME = { easy: 'Easy', medium: 'Medium', hard: 'Hard', expert: 'Expert', mixed: 'Mixed' };
  function continueButton(cls) {
    const s = readSave();
    if (!s) return null;
    return makeButton('Continue: round ' + s.round + ' vs ' + (LEVEL_NAME[s.level] || s.level), '#d9f0ff', 0, resumeGame, cls);
  }

  // Continue plus a small way to throw the saved game away; adds nothing without a save.
  function addContinue(parent, cls) {
    const cont = continueButton(cls);
    if (!cont) return;
    parent.appendChild(cont);
    const d = makeButton('Discard saved game', '#ffffff', 0, function () {
      if (!confirm('Discard the saved game? This cannot be undone.')) return;
      try { localStorage.removeItem(SAVE_KEY); } catch (e) { /* no storage */ }
      render();
    }, 'discard');
    parent.appendChild(d);
  }

  function startGame(mode, people) {
    const humans = [];
    for (let i = 0; i < (people || 1); i++) humans.push(i);
    g = Game.createGame({
      seed: seed, level: mode === 'auto' ? 'expert' : mode, auto: mode === 'auto',
      levels: mode === 'mixed' ? Game.mixedLevels(humans) : undefined,
      log: logFn, map: map || undefined, quick: true, humans: humans,
    });
    Game.beginGame(g);
    lastHuman = g.current;
    if (g.auto) schedule();
    render();
  }

  // ---- auto mode timer ----------------------------------------------------
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(autoStep, delayMs);
  }
  function autoStep() {
    if (!g || g.over || paused) return;
    Game.stepTurn(g);
    render();
    if (!g.over) schedule();
  }

  function autoRow() {
    const row = el('div', 'row');
    row.appendChild(makeButton(paused ? 'Resume' : 'Pause', '#d9e6f7', 130, function () {
      paused = !paused;
      if (!paused) schedule(); else clearTimeout(timer);
    }));
    row.appendChild(makeButton('Faster', '#e8f0e8', 110, function () { delayMs = Math.max(50, Math.floor(delayMs / 2)); }));
    row.appendChild(makeButton('Slower', '#e8f0e8', 110, function () { delayMs = Math.min(2000, delayMs * 2); }));
    return [row];
  }

  function pickerRows() {
    const p = g.picker;
    const rows = [];
    const r1 = el('div', 'row');
    const span = p.max - p.min + 1;
    if (span <= 10) {
      for (let n = p.min; n <= p.max; n++) {
        r1.appendChild(makeButton(String(n), '#e8f0e8', 40, function () { Game.pickerConfirm(g, n); }, 'num'));
      }
    } else {
      r1.appendChild(makeButton('-10', '#eeeeee', 52, function () { Game.pickerStep(g, -10); }));
      r1.appendChild(makeButton('-1', '#eeeeee', 44, function () { Game.pickerStep(g, -1); }));
      r1.appendChild(makeButton('+1', '#eeeeee', 44, function () { Game.pickerStep(g, 1); }));
      r1.appendChild(makeButton('+10', '#eeeeee', 52, function () { Game.pickerStep(g, 10); }));
    }
    rows.push(r1);
    const r2 = el('div', 'row');
    r2.appendChild(makeButton(p.typed ? p.typed : String(p.value), p.typed ? '#fffbe6' : '#ffffff', 96, null, 'val'));
    r2.appendChild(makeButton('All', '#e8f0e8', 62, function () { Game.pickerConfirm(g, p.max); }));
    r2.appendChild(makeButton('Confirm', '#d9e6f7', 100, function () { Game.pickerSubmit(g); }));
    if (!SLEEK) r2.appendChild(makeButton('Clear', '#eeeeee', 88, function () { Game.pickerClearTyped(g); }));
    if (Game.canCancel(g)) r2.appendChild(makeButton('Cancel', '#f7d6d6', 88, function () { Game.cancel(g); }));
    rows.push(r2);
    return rows;
  }

  function actionRows() {
    const row = el('div', 'row');
    if (g.phase === 'actions' || (g.quick && g.phase === 'attackTo')) {
      if (!g.attackLocked) {
        // quick play attacks by clicking the map, so no Attack button there
        if (!g.quick) row.appendChild(makeButton('Attack (a)', '#f7d6d6', 150, function () { Game.pressAttack(g); }));
        row.appendChild(makeButton(SLEEK ? 'Fortify' : 'Fortify (f)', '#d9e6f7', SLEEK ? 0 : 150, function () { Game.pressFortify(g); }, '', 'F'));
      } else {
        row.appendChild(makeButton(SLEEK ? 'Move more' : 'Fortify Again (f)', '#d9e6f7', SLEEK ? 0 : 200, function () { Game.pressFortify(g); }, '', 'F'));
      }
      row.appendChild(makeButton(SLEEK ? 'End turn' : 'End Turn (e)', '#e6e6e6', SLEEK ? 0 : 155, function () { endTurn(); }, '', 'E'));
      if (g.phase === 'attackTo') row.appendChild(makeButton('Deselect', '#eeeeee', SLEEK ? 0 : 120, function () { Game.cancel(g); }, '', 'Esc'));
    } else if (Game.canCancel(g)) {
      row.appendChild(makeButton('Cancel', '#f7d6d6', 110, function () { Game.cancel(g); }));
    }
    return row.children.length ? [row] : [];
  }

  // "All" works like holding Shift (place all, move all in, move all), for
  // touch screens where there is no Shift key. Shown on touch devices.
  let allMode = false;
  const TOUCH = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  function allButton() {
    return makeButton('All: ' + (allMode ? 'on' : 'off'), allMode ? '#ffe28a' : '#ffffff', 0,
      function () { allMode = !allMode; }, 'allbtn' + (allMode ? ' on' : ''));
  }

  function renderBar() {
    barEl.textContent = '';
    let rows = [];
    if (play) {
      const row = el('div', 'row');
      row.appendChild(makeButton(SLEEK ? 'Skip to my turn' : 'Skip to my turn (space)', '#d9e6f7', 0, skipPlayback, '', 'Space'));
      rows = [row];
    } else if (g && g.over) {
      const row = el('div', 'row');
      row.appendChild(makeButton(SLEEK ? 'Play again' : 'New game', '#d9e6f7', SLEEK ? 0 : 160, newGame));
      rows = [row];
    } else if (g && g.auto) rows = autoRow();
    else if (g && g.phase === 'picker') rows = pickerRows();
    else if (g) rows = actionRows();
    // touch: the All toggle while it is your turn to click the map
    if (TOUCH && g && !g.auto && !g.over && !play && handoff === null && Game.isHuman(g, g.current) &&
        ['reinforce', 'actions', 'attackTo', 'fortifyFrom', 'fortifyTo'].indexOf(g.phase) >= 0) {
      if (!rows.length) rows = [el('div', 'row')];
      rows[0].appendChild(allButton());
    }
    for (const r of rows) barEl.appendChild(r);
  }

  // ---- drawing ------------------------------------------------------------
  function renderTiles() {
    if (frameHl) { board.draw(g, map, frameHl); return; }
    const hl = { src: null, targets: [], pendingTo: null };
    if (g) {
      if (g.phase === 'attackTo') hl.targets = Game.attackTargets(g);
      if (g.sel !== null && g.phase !== 'attackFrom' && g.phase !== 'fortifyFrom') hl.src = g.sel;
      else if (g.pendingConquest) hl.src = g.pendingConquest.from;
      if (g.pendingConquest) hl.pendingTo = g.pendingConquest.to;
    }
    board.draw(g, map, hl);
  }

  function renderPanel() {
    drawPanel();
    if (!creditEl) { creditEl = el('div', ''); creditEl.id = 'credit'; creditEl.textContent = 'A GAME BY CUBICOBELUS'; }
    creditEl.style.display = g ? 'none' : '';
    // pinned to the bottom of the stage (portrait: of the panel, the page scrolls there)
    (document.body.classList.contains('portrait') ? $('panel') : stage).appendChild(creditEl);
  }
  function drawPanel() {
    nationsEl.textContent = '';
    legendEl.textContent = '';
    modesEl.textContent = '';
    if (!g) {
      if (SLEEK) {
        addContinue(modesEl, 'mode wide resume');
        el('div', 'title', modesEl).textContent = 'Opponents';
        const grid = el('div', 'menu', modesEl);
        for (const m of MODES.slice(0, 4)) grid.appendChild(makeButton(m[0], m[2], 0, function () { startGame(m[1]); }, 'mode'));
        modesEl.appendChild(makeButton(MIXED[0], MIXED[2], 0, function () { startGame('mixed'); }, 'mode wide mixed'));
        modesEl.appendChild(makeButton('Watch 4 bots', MODES[4][2], 0, function () { startGame('auto'); }, 'mode wide'));
        modesEl.appendChild(makeButton('Pass and play (2-4 people)', '#fde2c8', 0, function () { overlay = 'setup'; }, 'mode wide pnp'));
        if (board.sizes) {
          el('div', 'title island', modesEl).textContent = 'Island';
          const row = el('div', 'sizes', modesEl);
          for (const k of Object.keys(board.sizes)) {
            const b = makeButton(board.sizes[k].label, k === board.size ? '#111' : '#fff', 0, function () { newGame(k); }, 'size' + (k === board.size ? ' on' : ''));
            row.appendChild(b);
          }
          row.appendChild(makeButton('New map', '#fdf0cd', 0, function () { newGame(); }, 'size newmap'));
        }
        return;
      }
      const info = el('div', 'info', modesEl);
      info.textContent = 'Pick a mode to begin.';
      addContinue(modesEl, 'mode');
      for (const m of MODES.slice(0, 4).concat([MIXED], MODES.slice(4))) {
        modesEl.appendChild(makeButton(m[0], m[2], 0, function () { startGame(m[1]); }, 'mode'));
      }
      modesEl.appendChild(makeButton('Pass and play', '#fde2c8', 0, function () { overlay = 'setup'; }, 'mode'));
      return;
    }
    if (SLEEK) {
      for (let n = 0; n < 4; n++) {
        const alive = g.states[n].length > 0;
        const d = el('div', 'card' + (g.current === n && !g.over && alive ? ' turn' : '') + (alive ? '' : ' out'), nationsEl);
        d.style.setProperty('--c', NATION_TEXT[n]);
        const head = el('div', 'head', d);
        el('span', 'sw', head);
        el('span', 'name', head).textContent = Game.NAMES[n];
        if (Game.isHuman(g, n)) el('span', 'you', head).textContent = g.humans.length > 1 ? 'P' + (g.humans.indexOf(n) + 1) : 'YOU';
        else if (g.level === 'mixed') el('span', 'you lvl', head).textContent = LEVEL_NAME[g.levels[n]].toUpperCase();
        if (!alive) { el('div', 'big', d).textContent = 'out'; continue; }
        el('div', 'big', d).textContent = String(Game.totalTroops(g, n));
        el('div', 'small', d).textContent = g.states[n].length + ' realms · +' + Game.calculateReinforcements(g, n) + '/turn';
      }
    } else for (let n = 0; n < 4; n++) {
      const d = el('div', 'nation', nationsEl);
      d.style.color = g.current === n && !g.over ? NATION_TEXT[n] : '#000';
      const name = Game.NAMES[n];
      const gain = g.states[n].length ? Game.calculateReinforcements(g, n) : 0;
      el('div', 'l1', d).textContent = name + ' Troops: ' + Game.totalTroops(g, n);
      el('div', 'l1', d).textContent = name + ' Territories: ' + g.states[n].length;
      el('div', 'l3', d).textContent = '+' + gain + ' per turn' +
        (g.level === 'mixed' && !Game.isHuman(g, n) ? ' · ' + LEVEL_NAME[g.levels[n]] : '');
    }

    const ownerOf = {};
    for (let n = 0; n < 4; n++) for (const c of Game.ownedContinents(g, n)) ownerOf[c.name] = n;
    board.legend(legendEl, g, map, ownerOf);
  }

  function eventText(ev) {
    const NAMES = Game.NAMES;
    const me = NAMES[ev.nation];
    const nm = (t) => Game.tileName(g, t);
    switch (ev.type) {
      case 'attack':
        return ev.conquered
          ? me + ' took ' + nm(ev.to) + ' from ' + NAMES[ev.defender] + ' (lost ' + ev.lost + ')'
          : me + ' failed at ' + nm(ev.to) + ' (lost ' + ev.lost + ')';
      case 'place': return me + ' placed ' + ev.amount + ' on ' + nm(ev.tile);
      case 'move': return me + ' moved ' + ev.amount + ': ' + nm(ev.from) + ' -> ' + nm(ev.to);
      case 'eliminate': return me + ' eliminated ' + NAMES[ev.defender];
    }
    return '';
  }

  // The Wilds feed: a few words per move.
  function shortText(ev) {
    const me = Game.NAMES[ev.nation];
    const nm = (t) => Game.tileName(g, t);
    switch (ev.type) {
      case 'attack': return ev.conquered ? me + ' took ' + nm(ev.to) : me + ' lost at ' + nm(ev.to);
      case 'place': return me + ' +' + ev.amount + ' ' + nm(ev.tile);
      case 'move': return me + ' ' + ev.amount + ' \u2192 ' + nm(ev.to);
      case 'eliminate': return me + ' knocked out ' + Game.NAMES[ev.defender];
    }
    return '';
  }

  // The one instruction line on the Wilds page (touch screens: "All" stands in for Shift).
  function instruction() {
    const t = instructionText();
    return TOUCH ? t.replace('Shift-click', 'All button') : t;
  }
  function instructionText() {
    if (!g) return 'Choose your opponents';
    const nm = (t) => Game.tileName(g, t);
    if (g.over) {
      const w = g.result ? g.result.winner : -1;
      if (g.auto) return Game.NAMES[w] + ' wins';
      return w === 0 ? 'You win!' : 'Defeated';
    }
    if (g.auto) return Game.NAMES[g.current] + ' is playing';
    if (!Game.isHuman(g, g.current) || g.phase === 'bots') return 'Bots are moving';
    if (handoff !== null) return 'Pass to ' + Game.NAMES[g.current];
    const who = g.humans.length > 1 ? Game.NAMES[g.current] + ': ' : '';
    const t = instructionPhase();
    return t ? who + t : t;
  }
  function instructionPhase() {
    const nm = (t) => Game.tileName(g, t);
    switch (g.phase) {
      case 'reinforce': return 'Place ' + g.pool + (g.pool === 1 ? ' troop' : ' troops') + '   (Shift-click: all)';
      case 'actions': return g.attackLocked ? 'Move troops, or end your turn' : 'Pick a realm to attack from';
      case 'attackFrom': return 'Pick a realm to attack from';
      case 'attackTo': return 'Attack from ' + nm(g.sel) + '   (Shift-click: all move in)';
      case 'fortifyFrom': return 'Move troops from...';
      case 'fortifyTo': return 'Move from ' + nm(g.sel) + ' to...   (Shift-click: all)';
      case 'picker': return g.picker.purpose === 'conquest' ? 'How many move in?'
        : g.picker.purpose === 'fortify' ? 'How many move?' : 'How many go here?';
    }
    return '';
  }

  // Wilds: a rejected click (the game's own message) shows briefly.
  const NOTE_RE = /only has|can't|Pick an enemy|not connected|Click one of your own|Pick a different|failed|need more than/;
  let noteTimer = null, lastNoteLine = '';
  function showNote() {
    if (!g || !g.statusLines.length) return;
    const line = g.statusLines[g.statusLines.length - 1];
    if (line === lastNoteLine || !NOTE_RE.test(line)) { lastNoteLine = line; return; }
    lastNoteLine = line;
    const t = $('toast');
    t.textContent = line.replace(/\.$/, '');
    t.classList.add('on');
    clearTimeout(noteTimer);
    noteTimer = setTimeout(function () { t.classList.remove('on'); }, 2200);
  }

  function renderMoves() {
    const box = $('moves');
    box.textContent = '';
    if (SLEEK && !g) return;                     // nothing to show on the opponents menu
    el('div', 'title', box).textContent = SLEEK ? 'Moves' : 'Last moves';
    const evs = g ? g.events.filter((e) => e.type !== 'movein').slice(SLEEK ? -7 : -6) : [];
    for (const ev of evs) {
      const d = el('div', 'line ' + NATION_CSS[ev.nation], box);
      d.textContent = SLEEK ? shortText(ev) : eventText(ev);
    }
  }

  function render() {
    // While a playback runs, any redraw (a button, a key) shows the current
    // frame, never the real board ahead of time.
    if (play && !inFrame) { drawFrame(play.frames[Math.max(0, play.i - 1)]); return; }
    if (!inFrame) recordGame();               // before the stats screen can be drawn
    renderMoves();
    roundEl.textContent = g && g.round > 0 ? 'Round ' + g.round : '';
    statusEl.textContent = '';
    renderBotView();
    renderOverlay();
    if (play) {
      el('div', SLEEK ? 'instr' : '', statusEl).textContent =
        Game.NAMES[g.current] + ' is moving...' + (SLEEK ? '' : '  (Space: skip to your turn)');
    } else if (SLEEK) {
      el('div', 'instr', statusEl).textContent = instruction();
      showNote();
    } else {
      const lines = g ? g.statusLines : ['Pick a mode to begin.'];
      for (const l of lines) el('div', '', statusEl).textContent = l;
    }
    renderTiles();
    renderPanel();
    renderBar();
    if (!inFrame) writeSave();
  }

  // ---- bot turn playback ----------------------------------------------------
  /* End Turn runs the bots at once (the rules are synchronous) while a
   * recorder keeps a snapshot of the board after every bot move. In Watch
   * mode those frames are then shown one by one with the moved-on realm
   * highlighted; Skip (or Space) jumps to the real board. Instant shows the
   * result straight away. The choice is kept in this browser. */
  const VIEW_KEY = 'nineRealms.botMoves';
  let watchBots = true;
  try { watchBots = localStorage.getItem(VIEW_KEY) !== 'instant'; } catch (e) { /* no storage */ }
  let play = null;          // { frames, i, timer } while a playback runs
  let frameHl = null;       // highlight for the frame being drawn
  let inFrame = false;      // true while drawFrame is rendering
  const FRAME_MS = { place: 260, attack: 420, move: 320, eliminate: 900 };

  function endTurn() {
    if (!g || g.auto || g.over || play) return false;
    if (!watchBots) {
      const ok0 = Game.pressEndTurn(g);
      if (ok0) afterTurnChange();
      return ok0;
    }
    const frames = [];
    const snap = () => ({ owner: g.owner.slice(), troops: g.troops.slice(),
      states: g.states.map((x) => x.slice()), round: g.round });
    g.onEvent = function (ev) {
      if (ev.type === 'movein') {            // fold the move-in into the battle it ends
        if (frames.length) Object.assign(frames[frames.length - 1], snap());
        return;
      }
      frames.push(Object.assign({ ev: ev, nation: g.current, events: g.events.slice() }, snap()));
    };
    let ok;
    try { ok = Game.pressEndTurn(g); } finally { g.onEvent = null; }
    if (ok && frames.length) {
      play = { frames: frames, i: 0, timer: null };
      stepPlayback();
    } else if (ok) afterTurnChange();
    return ok;
  }

  function stepPlayback() {
    if (!play) return;
    if (play.i >= play.frames.length) { endPlayback(); return; }
    drawFrame(play.frames[play.i]);
    if (play.frames[play.i].ev.type === 'attack') battlePop(play.frames[play.i].ev);
    const ms = FRAME_MS[play.frames[play.i].ev.type] || 300;
    play.i++;
    play.timer = setTimeout(stepPlayback, ms);
  }

  // Draw one frame by lending its board to the game object for one render.
  function drawFrame(f) {
    const keys = ['owner', 'troops', 'states', 'current', 'events', 'round', 'phase', 'sel',
      'pendingConquest', 'picker', 'over'];
    const real = {};
    for (const k of keys) real[k] = g[k];
    const ev = f.ev;
    frameHl = { src: null, targets: [], pendingTo: null };
    if (ev.type === 'attack' || ev.type === 'move') { frameHl.src = ev.from; frameHl.targets = [ev.to]; }
    else if (ev.type === 'place') frameHl.targets = [ev.tile];
    Object.assign(g, { owner: f.owner, troops: f.troops, states: f.states, current: f.nation,
      events: f.events, round: f.round, phase: 'bots', sel: null, pendingConquest: null,
      picker: null, over: false });
    inFrame = true;
    try { render(); } finally { Object.assign(g, real); frameHl = null; inFrame = false; }
  }

  function endPlayback() {
    if (!play) return;
    clearTimeout(play.timer);
    play = null;
    afterTurnChange();
    render();
  }
  function skipPlayback() { endPlayback(); }

  function renderBotView() {
    const v = $('botview');
    if (!v) return;
    v.textContent = 'Bot moves: ' + (watchBots ? 'watch' : 'instant');
    v.style.display = g && g.auto ? 'none' : '';
  }
  (function () {
    const v = $('botview');
    if (!v) return;
    v.addEventListener('click', function () {
      watchBots = !watchBots;
      try { localStorage.setItem(VIEW_KEY, watchBots ? 'watch' : 'instant'); } catch (e) { /* no storage */ }
      if (!watchBots && play) endPlayback(); else render();
    });
  })();

  // ---- battle feedback ------------------------------------------------------
  // Each battle shows its losses floating up from both realms for a moment.
  function battlePop(ev) {
    if (!board.pointOf) return;
    const pop = function (t, text, cls) {
      const p = board.pointOf(t);
      if (!p) return;
      const d = el('div', 'pop ' + cls, boardEl);
      d.textContent = text;
      d.style.left = p[0] + 'px';
      d.style.top = p[1] + 'px';
      setTimeout(function () { d.remove(); }, 1100);
    };
    if (ev.lost) pop(ev.from, '-' + ev.lost, 'loss');
    if (ev.conquered) pop(ev.to, 'taken', 'won');
    else if (ev.defLost) pop(ev.to, '-' + ev.defLost, 'loss');
    else pop(ev.to, 'held', 'held');
  }

  // ---- pass and play ----------------------------------------------------------
  // Two to four people share one device. When the turn moves from one person
  // to another, a screen asks to pass the device before the board is used.
  let handoff = null;       // seat waiting to take the device, or null
  let lastHuman = 0;        // the person who played last
  function afterTurnChange() {
    if (!g || g.over || g.humans.length < 2 || !Game.isHuman(g, g.current)) return;
    if (g.current !== lastHuman) handoff = g.current;
    lastHuman = g.current;
  }

  // ---- overlays: how to play, stats, pass the device, pass-and-play setup ------
  let overlay = null;       // 'help' | 'stats' | 'setup' | null
  let setupPeople = 2, setupLevel = 'medium';
  const HELP_KEY = 'nineRealms.helpSeen';
  const STATS_KEY = 'nineRealms.stats';

  function readStats() {
    try { return JSON.parse(localStorage.getItem(STATS_KEY)) || {}; } catch (e) { return {}; }
  }
  // One finished single-player game into the record: by page, level and size.
  function recordGame() {
    if (!g || !g.over || g.auto || g.humans.length > 1 || g.statsDone) return;
    g.statsDone = true;
    const st = readStats();
    const key = (SLEEK ? 'wilds' : 'classic') + '|' + g.level + '|' + (board.size || '-');
    const r = st[key] || { played: 0, won: 0, fastest: 0 };
    r.played++;
    if (g.result && g.result.winner === 0) {
      r.won++;
      if (!r.fastest || g.round < r.fastest) r.fastest = g.round;
    }
    st[key] = r;
    try { localStorage.setItem(STATS_KEY, JSON.stringify(st)); } catch (e) { /* no storage */ }
  }

  function card(title) {
    const ov = $('overlay');
    ov.textContent = '';
    ov.className = 'on';
    const c = el('div', 'ovcard', ov);
    el('div', 'ovtitle', c).textContent = title;
    return c;
  }
  function closeOverlay() { overlay = null; render(); }

  function renderOverlay() {
    const ov = $('overlay');
    if (!ov) return;
    if (handoff !== null && g && !g.over) {
      const c = card('Pass to ' + Game.NAMES[handoff]);
      ov.classList.add('solid');            // the map is hidden while the device changes hands
      c.style.setProperty('--c', NATION_TEXT[handoff]);
      c.classList.add('pass');
      el('div', 'ovtext', c).textContent = 'Hand the device to the ' + Game.NAMES[handoff] +
        ' player. The map stays hidden until they are ready.';
      c.appendChild(makeButton("I'm " + Game.NAMES[handoff] + ' - start my turn', '#d9f0ff', 0,
        function () { handoff = null; }, 'ovbtn'));
      return;
    }
    if (overlay === 'help') {
      const c = card('How to play');
      const items = [
        ['Goal', 'Take every realm on the map. You are Red; three bots play the other colours.'],
        ['1. Place troops', 'Click your realms to add troops one at a time. Shift-click (or the All button on a phone) places them all.'],
        ['2. Attack', 'Click one of your realms, then an enemy next to it. The % under the target is your chance to win. Win, and you choose how many troops move in. Keep attacking as long as you like.'],
        ['3. Move troops', 'Optional: Fortify moves troops between your realms that are joined up. After that you cannot attack again this turn.'],
        ['4. End turn', 'The bots move next. Watch their moves, or switch Bot moves to instant; Space skips ahead.'],
        ['Troops per turn', '3, plus one for every 3 realms you hold, plus continent bonuses.'],
        ['Continents', 'Hold every realm in a continent to earn its bonus every turn. The key shows each bonus; a held continent glows in its owner\'s colour.'],
        ['Dice', 'The attacker rolls up to 3 dice and the defender up to 2; ties go to the defender. Bigger stacks win more often.'],
        ['Opponents', 'Pick Easy, Medium, Hard or Expert bots, or Mixed: each bot gets a random level, shown on its card.'],
        ['Pass and play', '2 to 4 people share one device and take turns, with bots in any empty seats. Pass the device when the screen says so.'],
      ];
      const list = el('div', 'helplist', c);
      for (const [h, t] of items) {
        const row = el('div', 'helprow', list);
        el('div', 'hh', row).textContent = h;
        el('div', 'ht', row).textContent = t;
      }
      c.appendChild(makeButton('Got it', '#d9e6f7', 0, function () {
        try { localStorage.setItem(HELP_KEY, '1'); } catch (e) { /* no storage */ }
        closeOverlay();
      }, 'ovbtn'));
      return;
    }
    if (overlay === 'stats') {
      const c = card('Your record' + (SLEEK ? ' on Wilds' : ' on Classic'));
      const st = readStats();
      const page = SLEEK ? 'wilds' : 'classic';
      const table = el('table', 'stats', c);
      const head = el('tr', '', table);
      for (const h of ['', 'Played', 'Won', 'Win %', 'Fastest win']) el('th', '', head).textContent = h;
      let any = false;
      for (const [lv, name] of [['easy', 'Easy'], ['medium', 'Medium'], ['hard', 'Hard'], ['expert', 'Expert'], ['mixed', 'Mixed']]) {
        let played = 0, won = 0, fastest = 0;
        for (const k of Object.keys(st)) {
          const [pg, l] = k.split('|');
          if (pg !== page || l !== lv) continue;
          played += st[k].played; won += st[k].won;
          if (st[k].fastest && (!fastest || st[k].fastest < fastest)) fastest = st[k].fastest;
        }
        if (played) any = true;
        const tr = el('tr', '', table);
        el('td', 'lv', tr).textContent = name;
        el('td', '', tr).textContent = String(played);
        el('td', '', tr).textContent = String(won);
        el('td', '', tr).textContent = played ? Math.round(100 * won / played) + '%' : '-';
        el('td', '', tr).textContent = fastest ? fastest + (fastest === 1 ? ' round' : ' rounds') : '-';
      }
      if (!any) el('div', 'ovtext', c).textContent = 'No finished games yet. Games against bots are counted when they end.';
      const row = el('div', 'ovrow', c);
      row.appendChild(makeButton('Close', '#d9e6f7', 0, closeOverlay, 'ovbtn'));
      if (any) row.appendChild(makeButton('Reset', '#f7d6d6', 0, function () {
        const keep = {};
        for (const k of Object.keys(st)) if (k.split('|')[0] !== page) keep[k] = st[k];
        try { localStorage.setItem(STATS_KEY, JSON.stringify(keep)); } catch (e) { /* no storage */ }
      }, 'ovbtn'));
      return;
    }
    if (overlay === 'setup') {
      const c = card('Pass and play');
      el('div', 'ovtext', c).textContent = 'Play with friends on this one device. Take turns, and pass it on when the screen says so. Bots fill any empty seats.';
      el('div', 'ovlabel', c).textContent = 'How many people?';
      const r1 = el('div', 'ovrow', c);
      for (const n of [2, 3, 4]) {
        r1.appendChild(makeButton(String(n), n === setupPeople ? '#111' : '#fff', 0, function () { setupPeople = n; },
          'ovpick' + (n === setupPeople ? ' on' : '')));
      }
      el('div', 'ovtext small', c).textContent = 'Seats: ' + Game.NAMES.slice(0, setupPeople).join(', ') +
        (setupPeople < 4 ? '; bots play ' + Game.NAMES.slice(setupPeople).join(', ') : '') + '.';
      if (setupPeople < 4) {
        el('div', 'ovlabel', c).textContent = 'Bots';
        const r2 = el('div', 'ovrow', c);
        for (const [lv, name] of [['easy', 'Easy'], ['medium', 'Medium'], ['hard', 'Hard'], ['expert', 'Expert'], ['mixed', 'Mixed']]) {
          r2.appendChild(makeButton(name, lv === setupLevel ? '#111' : '#fff', 0, function () { setupLevel = lv; },
            'ovpick' + (lv === setupLevel ? ' on' : '')));
        }
      }
      const r3 = el('div', 'ovrow', c);
      r3.appendChild(makeButton('Start', '#d9f2d9', 0, function () { overlay = null; startGame(setupLevel, setupPeople); }, 'ovbtn'));
      r3.appendChild(makeButton('Back', '#eeeeee', 0, closeOverlay, 'ovbtn'));
      return;
    }
    ov.className = '';
    ov.textContent = '';
  }

  (function () {
    const hb = $('helpbtn'), sb = $('statsbtn');
    if (hb) hb.addEventListener('click', function () { overlay = 'help'; render(); });
    if (sb) sb.addEventListener('click', function () { overlay = 'stats'; render(); });
    let seen = false;
    try { seen = localStorage.getItem(HELP_KEY) === '1'; } catch (e) { /* no storage */ }
    if (!seen) overlay = 'help';
  })();

  // ---- keyboard -----------------------------------------------------------
  document.addEventListener('keydown', function (ev) {
    if (play && (ev.key === ' ' || ev.key === 'Enter' || ev.key === 'Escape')) {
      ev.preventDefault();
      skipPlayback();
      return;
    }
    if (play) return;
    if (overlay || handoff !== null) {
      if (ev.key === 'Escape' && overlay) { closeOverlay(); ev.preventDefault(); }
      else if (ev.key === 'Enter' && handoff !== null) { handoff = null; render(); ev.preventDefault(); }
      return;
    }
    if (!g || g.auto || g.over || ev.ctrlKey || ev.altKey || ev.metaKey) return;
    const k = ev.key;
    let handled = false;
    if (g.phase === 'picker') {
      if (/^[0-9]$/.test(k)) { Game.pickerDigit(g, k); handled = true; }
      else if (k === 'Backspace') { Game.pickerBackspace(g); handled = true; }
      else if (k === 'Enter') { Game.pickerSubmit(g); handled = true; }
      else if (k === 'Escape') { Game.escapeKey(g); handled = true; }
    } else if (k === 'Escape') {
      handled = Game.escapeKey(g);
    } else if (g.phase === 'actions' || (g.quick && g.phase === 'attackTo')) {
      const lower = k.toLowerCase();
      if (lower === 'a') handled = Game.pressAttack(g);
      else if (lower === 'f') handled = Game.pressFortify(g);
      else if (lower === 'e') handled = endTurn();
    }
    if (handled) { ev.preventDefault(); render(); }
  });

  // Test hook: lets automated checks read the live game.
  window.nineRealmsDebug = function () { return g; };

  if (new URLSearchParams(location.search).get('resume') === '1') {
    const s0 = readSave();
    if (s0 && s0.seed === seed) resumeGame();
  }

  render();
})();

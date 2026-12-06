# Nine Realms

A four-nation conquest game. You lead red against three bots (blue, orange, green) on a generated island (**Wilds**) or the classic 9x9 board. Hold a whole continent to earn its bonus troops each turn. Conquer the whole map to win.

![Nine Realms: four colored nations fighting over a generated island.](preview.jpg)

## Play

**Play in your browser: https://cubicobelus.github.io/nine-realms/** (works on phones too).

Or run it offline: double-click `index.html` (Chrome or Edge, no server, no build). It opens **Wilds**; the **Classic** 9x9 board is the second tab (`classic.html`). Add `?seed=N` to the address to replay a particular map, for example `index.html?seed=42`. The seed is shown small in the corner.

**How to play** (top of the page) explains the rules; it opens by itself on your first visit. **Stats** shows your wins and losses against each bot level. **Pass and play** lets 2 to 4 people share one device and take turns, with bots in any empty seats; a screen asks you to pass the device between people.

Your game is saved in this browser on every one of your turns; open the page again and press **Continue**. It works on phones too: the board goes on top in portrait, and an **All** button stands in for Shift.

Pick a mode: Easy, Medium, Hard, Expert, Mixed (each bot gets a random level, never all the same, shown on its card), or Auto (four expert bots play each other; Pause, Faster and Slower control it). A round counter sits in the top right.

## Wilds

The **Wilds** tab (`index.html`) plays the same rules on a generated island instead of the grid: about 45 realms with irregular borders, coastlines and lakes, mountains nobody can cross, and dashed sea lanes that join outlying islands. Continents come in different sizes; a continent's bonus grows with its size and its borders. Every realm starts with one of the four nations (no neutral space). `?seed=N` replays a map here too. Pick the island size (Small about 30 realms, Medium 45, Large 60, or `?size=s|m|l`) and press **New map** for a fresh island. Hover a realm for its name, continent and troops; hover a continent in the key to light it up on the map. While you attack, the odds of taking each target show under it.

## Turn

1. Reinforce: each click on your tile adds 1 troop; Shift-click puts all that are left there.
2. Attack: click your tile (more than 1 troop), then an enemy next to it. Hover an enemy first to see your odds of taking it. After a win you choose how many troops move in (Enter takes the most; Shift-click the enemy to move all but one straight away), and the conquered tile stays selected so you can keep going. Click another of your tiles to attack from there instead; click the selected tile again, Escape or Deselect to stop.
3. Fortify (f): click a tile to move troops from, then a tile of yours connected to it through your own tiles, then choose how many move (Shift-click moves all but one). You can fortify several times, but once you press Fortify you can no longer attack that turn.
4. End Turn (e). The bots then play; with **Bot moves: watch** (top right) each of their moves is shown in turn with the realm highlighted, and Skip or Space jumps straight to your turn. Click it to switch to **instant**. The choice is remembered in this browser.

In a number picker, type digits and press Enter, or click; Escape clears typed digits first, then steps back.

Starts are random but never too lopsided: the deal is redone until no nation has more than 4 realms or 15 troops over another (Wilds: 3 realms, 11 troops).

Dice: attacker rolls up to 3 (leaving one troop behind), defender up to 2, ties go to the defender. Reinforcements are 3 + territories / 3 + continent bonuses, never below 3.

## Bots

- Easy: random attacks, random reinforcement tile, 1 to 3 random fortify moves.
- Medium: reinforces the front tile with the best shot at a weak neighbour, makes up to 4 attacks a turn at 60% or better odds, and fortifies safe stacks to its busiest front tile. No continent planning (that is Hard).
- Hard: scores every attack with exact dice odds and continent value, places reinforcements where pressure is highest.
- Expert: hard plus a look ahead at the reply it invites, and it weighs targets by how strong each nation is (troops plus income), going after the leader and finishing off nearly dead nations.
  On top of that it plans each turn by look-ahead: it tries about a dozen whole-turn plans (where to put reinforcements, whom to attack) on copies of the game, plays each forward two rounds with random dice, and plays the plan with the best average result (`src/search.js`, about 100 ms a turn). The earlier one-pass Expert is kept as the bench level `expert2`.

Add ?debug to the URL to log bot moves to the browser console.

## Tests and benchmark

Needs Node 20+; there are no dependencies.

    node --test
    node tools/bench.js expert hard 200 1
    node tools/bench.js --solo expert expert2 1000 1 --jobs 8
    node tools/bench.js hard medium 400 1 --map wilds

`bench.js <levelA> <levelB> <games> [seed]` plays headless bot games. Seats rotate: on even games A holds red and orange and B holds blue and green, on odd games they swap. It prints wins per level. `--map wilds` plays on Wilds maps (`--map wilds:30` small, `wilds:62` large).

Other tools: `tools/duel.js` (is a new bot better? one against three, with a verdict), `tools/sweep.js` (try every combination of bot settings), `tools/diag.js` (how fast games are decided and whether bots gang up on the leader), `tools/startodds.js` (how much a good start is worth, per map or across many), `tools/posfit.js` (a formula for who is winning). Each file's first lines say how to run it.

## Layout

- `src/game.js` state and rules (no DOM)
- `src/bots.js` odds solver and the four bot levels (no DOM)
- `src/search.js` the Expert's look-ahead planning
- `src/mapgen.js` Wilds map generator (no DOM)
- `src/ui.js`, `classic.html`, `style.css` drawing and input; `src/wilds-board.js` and `index.html` the Wilds board
- `tests/rules.test.js`, `tools/`

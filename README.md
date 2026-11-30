# Nine Realms

A four-nation conquest game on a 9x9 board. You lead red against three bots (blue, orange, green). Some tiles are neutral space and never change hands. Own every non-space tile of a 3x3 continent to earn its bonus troops each turn. Conquer the whole map to win.

## Play

Double-click `index.html` (Chrome or Edge, no server, no build). Add `?seed=N` to the address to replay a particular map, for example `index.html?seed=42`. The seed is shown small in the corner.

Pick a mode: Easy, Medium, Hard, Expert, or Auto (four expert bots play each other; Pause, Faster and Slower control it).

## Turn

1. Reinforce: click your tiles to place your reinforcements (you may split them).
2. Then choose an action: Attack (a), Fortify (f) or End Turn (e).
   - Attack: click your tile (more than 1 troop), then an adjacent enemy tile. The winner of a conquest moves troops in.
   - Fortify: click a tile to move troops from, then a tile of yours connected to it through your own tiles. You can fortify several times, but once you press Fortify you can no longer attack that turn.
3. Escape or the Cancel button steps back in any selection or number picker (not the conquest picker). In a picker, type digits and press Enter, or click; Escape clears typed digits first.

Dice: attacker rolls up to 3 (leaving one troop behind), defender up to 2, ties go to the defender. Reinforcements are 3 + territories / 3 + continent bonuses, never below 3.

## Bots

- Easy: random attacks, random reinforcement tile, 1 to 3 random fortify moves.
- Medium: reinforces the front tile with the best shot at a weak neighbour, makes up to 4 attacks a turn at 60% or better odds, and fortifies safe stacks to its busiest front tile. No continent planning (that is Hard).
- Hard: scores every attack with exact dice odds and continent value, places reinforcements where pressure is highest.
- Expert: hard plus a look ahead at the reply it invites, and it weighs targets by how strong each nation is (troops plus income), going after the leader and finishing off nearly dead nations.
  On top of that it plans each turn by look-ahead: it tries about a dozen whole-turn plans (where to put reinforcements, whom to attack) on copies of the game, plays each forward two rounds with random dice, and plays the plan with the best average result (`src/search.js`, about 100 ms a turn). The earlier one-pass Expert is kept as the bench level `expert2`.

Bot moves are printed to the browser console.

## Tests and benchmark

Needs Node 20+; there are no dependencies.

    node --test
    node tools/bench.js expert hard 200 1
    node tools/bench.js --solo expert expert2 1000 1 --jobs 8

`bench.js <levelA> <levelB> <games> [seed]` plays headless bot games. Seats rotate: on even games A holds red and orange and B holds blue and green, on odd games they swap. It prints wins per level.

## Layout

- `src/game.js` state and rules (no DOM)
- `src/bots.js` odds solver and the four bot levels (no DOM)
- `src/ui.js`, `index.html`, `style.css` drawing and input
- `tests/rules.test.js`, `tools/bench.js`

# Colony history: short design

Date: 2026-11-30

## Intent

Philip wants to step back through every colony made in a session, and to pick any earlier one to return to. "New colony" rerolls the rules, and an interesting specimen is lost forever today.

## Approaches

1. **Save each colony's recipe. Chosen by Philip.** Store the settings that define a colony and reseed from them when returning. The same rules re-form the same kinds of structures within seconds, though not at identical positions.
2. **Save an exact snapshot of every particle.** Rejected. It costs about 7–24 MB per colony and needs a capped history and a GPU readback on every departure. Since the motion is chaotic, it mostly buys identical positions rather than behavior.

## Design

**Recipe.** A recipe holds:

- the specimen number
- the rule regime and group count
- copies of the near and far affinity matrices, masses and ratio weights
- population, space, reach and momentum

It leaves out viewing preferences: speed, trail, theme, stir and engine. Those stay as the user has them. *Call made in this design.*

**When recipes are saved.** The current colony's entry is updated with its latest settings whenever you leave it: by New colony, by changing the regime or the group count (both reroll), or by jumping to another entry. Slider tweaks made to a colony are therefore kept with it. The colony that loads at startup, after auto-size, is the first entry.

**History is a list that only grows.** New colony always appends to the end, even after going back. Nothing is ever dropped from a session, so going back and then making a new colony doesn't erase anything you'd stepped back past. *Call made in this design.*

**Session only.** History lives in memory and is cleared on reload. *Call made in this design; saving across visits would be a separate feature.*

**Going back.** Selecting an entry restores its recipe:

- set the state;
- apply dynamics, which resizes the grid and refits the camera;
- reseed the particles;
- refresh the matrices and the panel, and show the entry's specimen number.

On the CPU engine, the population is clamped to 50,000, the same as switching engines.

**Controls.** A **History** row near the top of the panel, below New colony:

- a **Specimen** dropdown listing entries as `No. 0007 · 5 groups · Random`, with the current one selected;
- **◀ Previous** and **Next ▶** buttons that step through the list in order. Each button is disabled at its end of the list.

On phones these live in the Controls sheet. *Calls made in this design.*

**Code.** A new `js/history.js` owns the list: `record(recipe)`, `update(index, recipe)`, `entries()`, `current()` and `select(index)`. It has no DOM and no engine code. `main.js` builds recipes with `captureRecipe()` from `state` and `rules`, and restores them with `applyRecipe()`. `ui.js` renders the dropdown and buttons, and the dropdown is rebuilt when the list changes.

## Non-goals

- Saving history across reloads, sharing, or exporting colonies.
- Exact particle-state snapshots.
- Undoing slider changes within one colony.

## Testing

- Make three colonies and change a slider on the second.
  - Going back to the second restores its rules, masses, weights and the changed slider value, bit for bit.
  - Its specimen number shows, and a fresh colony is seeded with the right population.
- Previous and Next walk the list and disable at the ends.
- New colony made after going back appends a fourth entry and keeps all three earlier ones.
- On the CPU engine, restoring a 200,000-particle recipe clamps to 50,000.
- The existing suite still passes, including the CPU checksum test.

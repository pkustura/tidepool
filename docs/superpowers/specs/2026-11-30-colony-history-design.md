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

## Stretch: shareable link

Added at Philip's request after the history design was approved. This section needs its own approval.

**What the link carries.** The current colony's recipe, packed into a compact binary form and base64url-encoded into the URL hash: `https://pkustura.github.io/tidepool/#c=…`. The matrices, masses and weights are stored as exact 32-bit floats, so the rules arrive bit for bit. That comes to roughly 300–500 characters at 6 groups. It's a hash, not a query string, so it works on static GitHub Pages and never reaches a server. The format starts with a version byte so it can change later. *Calls made in this design.*

**Sharing.** A **Share link** button sits next to the history controls. It builds the link from the current colony, including any slider tweaks.
- On phones it opens the system share sheet (`navigator.share`) where available.
- Otherwise it copies the link to the clipboard and briefly changes the button label to "Copied".
- The address bar is not changed while you browse colonies. *Call made in this design.*

**Opening a link.**
- On load, a valid `#c=` code replaces the random first colony and becomes the first history entry, under its original specimen number.
- **Population follows the viewer's device.** Auto-size still runs. The viewer gets their own device's population, and the space is set so the density matches the sharer's colony: space = √(population / shared density), clamped to 600–20,000. Rules, reach and momentum come from the link. This way a link made on a strong desktop doesn't overwhelm a phone. *Call made in this design.*
- An invalid or unknown code is ignored, and the page loads normally.

**Code.** `js/share.js` with `encodeRecipe(recipe): string` and `decodeRecipe(code): recipe | null`, with no DOM. `main.js` reads `location.hash` at startup and applies the result after auto-size.

**Testing (share).**
- An encode/decode round trip is bit-exact at group counts 1 and 6.
- Corrupted, truncated and wrong-version codes decode to null.
- Loading the page with a code restores its rules exactly, at the shared density within 5%.
- The Share button produces a link that reproduces the current colony, slider tweaks included.

## Non-goals

- Saving history across reloads, or exporting colonies as files.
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

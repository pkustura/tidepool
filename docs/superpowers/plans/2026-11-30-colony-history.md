# Colony History and Share Link Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep every colony of a session as a recipe the user can step back to, and let a colony be shared as a URL that reproduces its rules.

**Architecture:** `js/history.js` is a DOM-free list of recipes with a current index. `main.js` captures the current state into a recipe and applies a recipe back. `ui.js` adds a History folder. `js/share.js` packs a recipe into a versioned binary form, base64url-encoded into the `#c=` URL hash, and unpacks it again.

**Tech Stack:** Vanilla ES modules, Tweakpane 4.0.5, the existing CPU and WebGPU engines. Browser tests run with `playwright-cli run-code`.

**Spec:** `docs/superpowers/specs/2026-11-30-colony-history-design.md`

## Global Constraints

- **Recipe shape:** `{ specimenNo, ruleMode, groupCount, near: Float32Array, far: Float32Array, mass: Float32Array, weight: Float32Array, population, spaceSize, reach, momentum }`. Recipes hold copies of the arrays, never live references.
- **Excluded from recipes:** speed (`timeScale`), trail, theme, stir and engine.
- **History only grows.** New colony always appends. The current colony's entry is updated with `captureRecipe()` whenever it's left. History lives in memory for the session only.
- **Specimen numbers are unique per session.** A new colony gets `max(all numbers seen) + 1`. Restoring an entry shows that entry's number.
- **CPU limit:** restoring on the CPU engine clamps population to `CPU_MAX_POP`, which is `50000`.
- **Labels:** dropdown entries read `No. 0007 · 5 groups · Random`, using `1 group` for a single group and the regime's `label` from `RULE_MODES`.
- **Share code format, version 1, little-endian:**
  - `u8 version = 1`
  - `u8 groupCount` (1–6)
  - `u8 ruleModeIndex`, an index into `RULE_MODE_KEYS`
  - `u16 specimenNo`
  - `u32 population` (200–1,000,000)
  - `u16 spaceSize` (600–20,000)
  - `u8 reach` (15–150)
  - `f32 momentum` (0.5–0.99)
  - then `near` (g² values), `far` (g²), `mass` (g) and `weight` (g), all `f32`
  - Base64url without padding, carried in `#c=<code>`. `decodeRecipe` returns `null` on any wrong length, version, out-of-range value or non-finite float.
- **Opening a link:** auto-size still runs and picks the population. Then `spaceSize = clamp(round200(√(population / sharedDensity)), 600, 20000)`, where `sharedDensity = shared.population / shared.spaceSize²`.
- **Share button copy:** `Share link`, which shows `Copied` for 1.5 s after copying to the clipboard. It uses `navigator.share` when that exists.
- The CPU engine's arithmetic is untouched. `tests/cpu-checksum.js` must still hash to `37ca1076`.
- No build step and no new libraries. Tests are self-contained `async page => {...}` files under `tests/` that wait on `window.__sim.ready` and return `{ pass, ... }`. Serve with `python3 -m http.server 8934` and run with `playwright-cli run-code --filename=tests/<name>.js`.

## Review Focus

1. **Restoring a recipe with a different group count.** Matrix sizes change, so the GPU rule buffers must reallocate and the matrix display must redraw. Covered in Task 1, where `history.js` makes colonies with 2 and 6 groups.
2. **Restoring a large recipe on the CPU engine.** It must clamp to 50,000. Covered in Task 1.
3. **Pasting a link into a tab that's already open.** Only the hash changes, so the page doesn't reload. It must still load the shared colony. Covered in Task 2 with a `hashchange` check.
4. **Opening a link from a device that falls back to CPU.** Population clamps, and density still matches the shared colony. Covered in Task 2 by loading a code with WebGPU removed.
5. **Clicking Previous several times quickly.** Each click reseeds. The panel's current entry must end up matching the running colony. Covered in Task 1 by three rapid clicks.

---

### Task 1: History list, recipes and the History folder

**Files:**
- Create: `js/history.js`, `tests/history.js`
- Modify: `js/main.js` (`newColony`, specimen numbering, recipes, handlers, the hook), `js/ui.js` (History folder)

**Interfaces:**
- Produces:
  - `js/history.js` exports `createHistory(): { record(recipe): number, update(index, recipe): void, select(index): recipe, entries(): recipe[], currentIndex(): number }`. `record` appends an entry and makes it current. `select` sets the current index and returns that entry.
  - `main.js` gets:
    - `captureRecipe(): recipe`
    - `applyRecipe(recipe, { keepPopulation = false } = {})`, which sets state and rules from the recipe, clamps population on CPU, calls `applyDynamics()`, loads a seeded colony, refreshes the matrices, physiology and dynamics in the panel, shows the specimen number, and calls `ui.setHistory`.
    - `goToEntry(index)`, which runs `history.update(current, captureRecipe())`, then `applyRecipe(history.select(index))`.
    - `newColony` now updates the current entry first, then records the new colony.
  - `ui.js`:
    - A `History` folder placed right after the Pause button, containing a `Specimen` list, a `◀ Previous` button, a `Next ▶` button, and in Task 2 a `Share link` button.
    - `ui.setHistory({ labels: string[], current: number })` rebuilds the list and sets each button's `disabled`.
    - Handlers `onHistorySelect(index)` and `onHistoryStep(delta)`.
  - The hook gets `history: { entries(), currentIndex() }`.

- [ ] **Step 1: Write `tests/history.js`.** It waits on `__sim.ready`, pauses the sim, then:

```js
// make colonies 2 and 3 via __sim.newColony(); colony 2 has groupCount 2, colony 3 has groupCount 6
// click '◀ Previous' -> current 1; snapshot rules (near/far/mass/weight) and set state.momentum = 0.6
// click 'Next ▶' then '◀ Previous' -> current 1 again
check(rules.near/far/mass/weight bit-equal to the snapshot && state.momentum === 0.6 && state.groupCount === 2);
check(specimen text === entry 1's specimenNo padded to 4 && (await particles()).n === state.population);
check(Previous disabled at index 0 && Next disabled at the last index);
// three rapid '◀ Previous' clicks from the end -> current 0, list selection === 0, running groupCount === entry 0's
// from index 1 call newColony() -> entries 4, current 3, entries 0..2 labels unchanged, new specimen = max + 1
// CPU clamp: on webgpu set population 200000 + newColony; newColony again; setEngine('cpu'); select that entry -> population 50000
```

- [ ] **Step 2: Run it.** Command: `playwright-cli run-code --filename=tests/history.js`. Expected: it fails, because `__sim.history` is undefined and no History buttons exist.

- [ ] **Step 3: Implement** `js/history.js`, the recipe functions and numbering in `main.js`, and the History folder in `ui.js`.

- [ ] **Step 4: Run the tests.** Run `history`, `cpu-checksum`, `ui-switch`, `scatter` and `autosize`. Expected: `"pass":true` for each.

- [ ] **Step 5: Commit.**

```bash
git add js tests/history.js
git commit -m "Keep a session history of colonies; step back to any earlier one"
```

---

### Task 2: Share link

**Files:**
- Create: `js/share.js`, `tests/share.js`
- Modify: `js/main.js` (startup and `hashchange`), `js/ui.js` (Share link button)

**Interfaces:**
- Consumes: Task 1's `captureRecipe`, `applyRecipe(recipe, { keepPopulation: true })`, the history and `ui.setHistory`.
- Produces:
  - `js/share.js` exports `encodeRecipe(recipe): string` and `decodeRecipe(code: string): recipe | null`.
  - `main.js` gets `loadSharedFromHash(): boolean`. It decodes `location.hash`, and if the code is valid:
    - it keeps the device's current population and computes the space from the shared density;
    - it applies the recipe with `keepPopulation`;
    - it puts the colony in history, replacing entry 0 if this is startup or recording it if a link was pasted later.
  - That function runs inside the `ready` chain after `autoSize()`, and again on `hashchange`.
  - `ui.js` adds a `Share link` button to the History folder, wired to `handlers.onShare()`.
  - `main.js` gets `onShare()`, which builds `location.origin + location.pathname + '#c=' + encodeRecipe(captureRecipe())`, then uses `navigator.share({ url })` if it exists, otherwise `navigator.clipboard.writeText` and the 1.5 s `Copied` label.

- [ ] **Step 1: Write `tests/share.js`.**

```js
// in page: const { encodeRecipe, decodeRecipe } = await import('/js/share.js')
check(roundTrip(recipeWith(groupCount 1)) bit-exact && roundTrip(recipeWith(groupCount 6)) bit-exact);
check(['', 'xyz', truncated(code), flipped(code), version2(code)].every(c => decodeRecipe(c) === null));
// addInitScript: stub navigator.clipboard.writeText -> window.__copied; delete navigator.share
// load; set state.momentum = 0.9; click 'Share link' -> decode window.__copied's hash
check(decoded rules bit-equal to rules && decoded.momentum === Math.fround(0.9) && button text 'Copied');
// load url + '#c=' + code (groupCount 3, specimenNo 42): after ready
check(rules equal exactly && state.groupCount === 3 && specimen text '0042' && history entry 0 is No. 0042);
check(|population/space² - shared density| / shared density < 0.05);
// open tab, set location.hash to another code -> after it settles the colony is that code's, appended to history
// with WebGPU removed (addInitScript on navigator.gpu): engine 'cpu', population <= 50000, density within 5%
```

- [ ] **Step 2: Run it.** Expected: it fails, because `/js/share.js` doesn't exist yet.

- [ ] **Step 3: Implement** `js/share.js`, `loadSharedFromHash` with the `hashchange` listener, `onShare` and the button.

- [ ] **Step 4: Run the full suite.** Run `theme`, `cpu-checksum`, `gestures`, `stir`, `canvas-size`, `gpu-roundtrip`, `gpu-sort`, `engine-parity`, `gpu-render`, `ui-switch`, `fallback`, `scatter`, `calibrate`, `autosize`, `autosize-guards`, `randomize`, `history` and `share`. Then open `--device="iPhone 15"` and run `no-page-zoom`. Expected: `"pass":true` everywhere.

- [ ] **Step 5: Commit.**

```bash
git add js tests/share.js
git commit -m "Share a colony as a link"
```

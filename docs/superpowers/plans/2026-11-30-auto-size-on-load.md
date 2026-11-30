# Auto-size on Load Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On load, size the colony to the device: time a throwaway colony on the active engine, then seed the largest population that fits a 6 ms step at today's density, capped so the first view stays legible on the screen.

**Architecture:** `js/calibrate.js` holds the constants and a pure `chooseSize()` function. `js/main.js` runs the timed probe, caches its measurement per engine in `localStorage`, applies the chosen size at startup and from a new **Fit to device** button, and exposes a `ready` promise so tests wait until sizing finishes.

**Tech Stack:** Vanilla ES modules, WebGPU and CPU engines behind the existing Engine interface, Tweakpane 4.0.5. Browser tests run with `playwright-cli run-code`.

**Spec:** `docs/superpowers/specs/2026-11-30-auto-size-on-load-design.md`

## Global Constraints

- Target density is `0.003125` particles per square unit. The budget is `6` ms per step. The safety factor is `0.8`. The minimum initial view zoom is `0.08`, applied to the shorter canvas side minus `40` px.
- Probe sizes: WebGPU uses `100000` particles and `20` timed steps. CPU uses `20000` particles and `10` timed steps. Both run `3` warm-up steps first, and every timing waits on `engine.flush()`.
- Engine population ranges: CPU `10000`–`50000`, WebGPU `20000`–`1000000`. Population rounds to the nearest `1000`. Space rounds to the nearest `200` and is clamped to `600`–`20000`.
- Fallback when the probe fails: population `50000`, space `4000`.
- Space slider range is `600`–`20000`, step `200`. `MIN_ZOOM = 0.015`. `cellSize = max(20, reach, ceil(max(world.w, world.h) / 512))`.
- The CPU engine's arithmetic is untouched. `tests/cpu-checksum.js` must still hash to `37ca1076`.
- No build step. Tests are self-contained `async page => {...}` files under `tests/` that return `{ pass, ... }`. Serve the repo with `python3 -m http.server 8934` and run tests with `playwright-cli run-code --filename=tests/<name>.js`. A test passes on `"pass":true`.
- Don't install browsers or tools.

## Review Focus

1. **Tests racing startup sizing.** Auto-size reseeds after the WebGPU switch, so every test must wait on `__sim.ready` before setting up its own colony. Otherwise a late auto-size overwrites the test's population or space. Covered in Task 2 by updating every test's startup wait.
2. **Large tanks with a small reach.** Space 20000 with reach 15 must stay at or below 512 × 512 grid cells and pass the GPU sort check. Covered in Task 1 by a `gpu-sort` case.
3. **A phone-sized screen.** The screen cap must hold the initial view zoom at 0.08 or closer. Covered in Task 1 by `chooseSize` cases at view 393.
4. **A failed probe.** A lost device or a timing of 0 or NaN must fall back to 50000 and 4000 without throwing. Covered in Task 1 (`chooseSize` returns `null`) and Task 2 (`autosize.js` forces a failure).
5. **The cache across screen sizes.** The cache stores only the measurement, so the screen cap is recomputed on every load. A rotated phone gets a fresh cap. Covered in Task 2 (`autosize.js` reloads at a different viewport).

---

### Task 1: Sizing math, grid growth and limits

**Files:**
- Create: `js/calibrate.js`, `tests/calibrate.js`
- Modify: `js/sim.js` (`gridDims` and `MIN_ZOOM`), `js/ui.js` (Space slider `max`), `tests/gpu-sort.js` (add a case)

**Interfaces:**
- Produces, in `js/calibrate.js`:
  - Exported constants: `TARGET_DENSITY`, `BUDGET_MS`, `SAFETY`, `MIN_VIEW_ZOOM`, `PROBE = { cpu: { n, steps }, webgpu: { n, steps } }`, `RANGE = { cpu: [min, max], webgpu: [min, max] }`, `FALLBACK = { population: 50000, spaceSize: 4000 }`.
  - `chooseSize({ engine: 'cpu'|'webgpu', probeN: number, msPerStep: number, viewMinCss: number }): { population: number, spaceSize: number } | null`. It returns `null` when `msPerStep` is not a finite number greater than 0.
  - `probeSpace(engine): number`, the space that holds `PROBE[engine].n` at the target density, rounded to 200.

- [ ] **Step 1: Write `tests/calibrate.js`.** It navigates to the page, waits for `window.__sim`, then runs `await import('/js/calibrate.js')` inside `page.evaluate` and checks:

```js
eq(chooseSize({ engine:'webgpu', probeN:100000, msPerStep:2.0, viewMinCss:1200 }), { population:240000, spaceSize:8800 });
eq(chooseSize({ engine:'webgpu', probeN:100000, msPerStep:0.5, viewMinCss:393 }),  { population:61000,  spaceSize:4400 });
eq(chooseSize({ engine:'cpu',    probeN:20000,  msPerStep:1.0, viewMinCss:1200 }), { population:50000,  spaceSize:4000 });
eq(chooseSize({ engine:'cpu',    probeN:20000,  msPerStep:30,  viewMinCss:1200 }), { population:10000,  spaceSize:1800 });
eq(chooseSize({ engine:'webgpu', probeN:100000, msPerStep:0.01, viewMinCss:4000 }).population, 1000000);
eq(chooseSize({ engine:'webgpu', probeN:100000, msPerStep:0,   viewMinCss:800 }), null);
eq(chooseSize({ engine:'webgpu', probeN:100000, msPerStep:NaN, viewMinCss:800 }), null);
// grid growth: space 20000, reach 15 -> at most 512 x 512 cells; space 1600, reach 35 unchanged (cellSize 35)
```

For the grid checks, set `__sim.state.reach` and `spaceSize`, call `applyDynamics()`, read `gridDims()`, then restore both.

- [ ] **Step 2: Run it.** Command: `playwright-cli run-code --filename=tests/calibrate.js`. Expected: it fails, because `/js/calibrate.js` doesn't exist yet.

- [ ] **Step 3: Implement** `js/calibrate.js`, the `gridDims` cell-size rule and `MIN_ZOOM` in `js/sim.js`, and the Space slider maximum in `js/ui.js`. `chooseSize` computes these steps in order:
  1. `perfN = probeN * BUDGET_MS / msPerStep * SAFETY`
  2. `spaceMax = (viewMinCss - 40) / MIN_VIEW_ZOOM`
  3. `screenN = TARGET_DENSITY * spaceMax²`
  4. `n = clamp(min(perfN, screenN), RANGE[engine])`, then round to 1000
  5. `spaceSize = clamp(round200(√(n / TARGET_DENSITY)), 600, 20000)`

- [ ] **Step 4: Add a `gpu-sort` case** `{ n: 5000, spaceSize: 20000, reach: 15 }` to `tests/gpu-sort.js`.

- [ ] **Step 5: Run the tests.** Run `tests/calibrate.js`, `tests/gpu-sort.js` and `tests/cpu-checksum.js`. Expected: `"pass":true` for each, and the checksum is `37ca1076`.

- [ ] **Step 6: Commit.**

```bash
git add js/calibrate.js js/sim.js js/ui.js tests/calibrate.js tests/gpu-sort.js
git commit -m "Add auto-size math; let grid cells grow for very large tanks"
```

---

### Task 2: Probe, startup sizing, cache and the Fit button

**Files:**
- Modify: `js/main.js`, `js/ui.js`, `bench.js`, and every file in `tests/` that navigates to the page (the startup wait)
- Create: `tests/autosize.js`

**Interfaces:**
- Consumes: Task 1's `chooseSize`, `probeSpace`, `PROBE` and `FALLBACK`.
- Produces:
  - `main.js` gets `async function autoSize({ force = false } = {}): Promise<void>`. In order, it:
    1. reads the cache entry for `engine.name`, unless `force` is set;
    2. if there's no cached entry, probes:
       - sets a `calibrating` flag, which makes the loop skip `engine.draw`, and pauses stepping;
       - sets the world to `probeSpace(engine.name)` and calls `engine.setGrid()`;
       - loads `seedColony(PROBE[name].n)`;
       - runs 3 warm-up steps and a flush, then times `PROBE[name].steps` steps and a flush;
       - restores the paused state and stores `{ probeN, msPerStep }`;
    3. calls `chooseSize` with `viewMinCss = min(view.w, view.h)`, falling back to `FALLBACK` if it returns null or the probe threw;
    4. sets `state.population` and `state.spaceSize`, calls `applyDynamics()`, loads `seedColony(state.population)`, then calls `ui.refreshDynamics()`.
  - The cache key is `tidepool-autosize-v1`, holding JSON `{ cpu?: { probeN, msPerStep }, webgpu?: { probeN, msPerStep } }`. Every read and write is wrapped in try/catch.
  - Startup becomes `window.__sim.ready = setEngine('webgpu').catch(() => {}).then(() => autoSize()).catch(() => {})`.
  - The hook adds `ready: Promise<void>`, `autoSize`, and a read-only `autoSizeSource`: `'probe' | 'cache' | 'fallback'`.
  - `ui.js` adds a `Fit to device` button at the end of the Dynamics folder, before Randomize, that calls `handlers.onFitToDevice()`. It also adds `refreshDynamics()` to the object `buildUI` returns, which refreshes only the population and space bindings. It must not call `pane.refresh()`, which re-reads stale mass proxies.

- [ ] **Step 1: Write `tests/autosize.js`.**

```js
// fresh: clear localStorage 'tidepool-autosize-v1', goto, await __sim.ready
check(sim.autoSizeSource === 'probe');
check(sim.engine.name === 'webgpu' && pop >= 20000 && pop <= 1000000);
check(Math.abs(pop / (space*space) - 0.003125) / 0.003125 < 0.05);
check((await sim.particles()).n === pop);
// reload, same viewport: source 'cache', same population and space
// setViewportSize(393, 659), reload: source 'cache', and min(view)/space-derived zoom >= 0.08 - 1e-9
//   i.e. space <= (min(w,h) - 40) / 0.08 unless pop sits at the engine minimum
// click the 'Fit to device' button: source 'probe' after it settles
// failure: set cache to { webgpu: { probeN: 100000, msPerStep: 0 } }, reload: source 'fallback', pop 50000, space 4000
```

- [ ] **Step 2: Run it.** Expected: it fails, because `__sim.ready` is undefined.

- [ ] **Step 3: Implement** `autoSize`, the cache, the `calibrating` draw skip, startup through `ready`, the hook members, the Fit button and `ui.refreshDynamics`.

- [ ] **Step 4: Make every test wait for sizing to finish.** In each test under `tests/` that navigates, and in `bench.js`, add `await page.evaluate(() => window.__sim.ready)` right after the existing wait for `window.__sim`. In `tests/theme.js`, drop the `defaultPop` check, since the population is now device-dependent and `autosize.js` covers it.

- [ ] **Step 5: Run the full suite.** Run `theme`, `cpu-checksum`, `gestures`, `canvas-size`, `gpu-roundtrip`, `gpu-sort`, `engine-parity`, `gpu-render`, `ui-switch`, `fallback`, `scatter`, `calibrate` and `autosize`. Then open the emulated phone with `playwright-cli open --device="iPhone 15"` and run `tests/no-page-zoom.js`. Expected: `"pass":true` everywhere, and the checksum is `37ca1076`.

- [ ] **Step 6: Check by eye.** Clear storage and take one screenshot each at desktop size (1280×800) and phone size (iPhone 15): `screenshots/autosize-desktop.png` and `screenshots/autosize-phone.png`. Write down the chosen population and space for each. The first view should look dense and alive, with visible structures, not static.

- [ ] **Step 7: Commit.**

```bash
git add js tests bench.js
git commit -m "Size the colony to the device on load; add Fit to device"
```

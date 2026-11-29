# Tidepool WebGPU Port Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a WebGPU engine that runs Tidepool's simulation entirely on the GPU, keep the CPU engine as fallback and as a switchable "before", and split the single-file app into readable ES modules.

**Architecture:** `index.html` keeps the markup and CSS and loads `js/main.js`. Shared settings and seeding live in `js/sim.js`. The two engines, `js/cpu-engine.js` and `js/gpu-engine.js`, implement one interface. The GPU step is a chain of compute passes: bin with atomics, a two-level prefix sum, a scatter into cell order, then force and integrate. A render pass draws instanced dots into an offscreen trail texture.

**Tech Stack:** Vanilla JavaScript ES modules, WebGPU and WGSL, Canvas 2D for the CPU engine, Tweakpane 4.0.5 from jsDelivr. Browser tests run through `playwright-cli run-code`.

**Spec:** `docs/superpowers/specs/2026-11-26-webgpu-port-design.md`

## Global Constraints

- **No build step and no bundler.** Modules load natively. GitHub Pages deploys the whole repository from `main` only.
- **Tweakpane stays** at `https://cdn.jsdelivr.net/npm/tweakpane@4.0.5/dist/tweakpane.min.js`. No other runtime libraries. The GPU work uses the raw WebGPU API.
- **The CPU engine's physics arithmetic is untouched.** The checksum test in Task 1 must keep passing after every task.
- **The Math.random call order inside `newColony` is unchanged:** rules (near, then far), masses, weights, then for each particle its x, its y and its group.
- **Physics constants, copied from the current code:** `COLLISION_R = 8`, `STIR_RADIUS = 150`, `STIR_STRENGTH = 0.9`, `WALL_MARGIN = 28`, `WALL_FORCE = 0.35`, `WALL_DAMP = 0.35`, `FORCE_SCALE = 0.62`, `MIN_ZOOM = 0.12`, `MAX_ZOOM = 4`, dot radius `1.6` world units, cell size `max(20, reach)`.
- **Slider ranges.** Group 1–6. Population 200–50,000 in CPU mode and 200–1,000,000 in WebGPU mode, step 100. Reach 15–150. Space 600–6000. The largest grid is 300 × 300 = 90,000 cells.
- **Default engine:** `'webgpu'` when available, otherwise `'cpu'`. Switching to CPU clamps the population to 50,000.
- **UI copy:** the engine switch is labeled `Engine` with options `CPU` and `WebGPU`. The fallback note reads `WebGPU unavailable` or `WebGPU lost, using CPU`. The readout adds stats labeled `Frame` (for example `16.7 ms`) and `FPS` (for example `60`).
- **Running tests.** Serve the repo root with `python3 -m http.server 8934`. Each test is a self-contained `async page => {...}` file under `tests/` that navigates to `http://localhost:8934/index.html` and returns `{ pass, ... }`. Run one with `playwright-cli run-code --filename=tests/<name>.js`. It passes when the result contains `"pass":true`.
- **Don't install browsers** or other tools without asking Philip first.

## Review Focus

1. **The inactive canvas has zero size.** The hidden canvas's box measures 0 × 0. Resizing must observe the always-visible canvas layer, never the hidden canvas, and a zero size must never reach the WebGPU texture code. Tested in Task 7, `tests/canvas-size.js`.
2. **Particle counts that aren't a multiple of the workgroup size, and very large grids.** Examples: n = 1001, and space 6000 with reach 15, which gives 90,000 cells. Every particle must be binned and every cell range must be valid. Tested in Task 5, `tests/gpu-sort.js`.
3. **Mass sliders and the stir while in WebGPU mode.** Both must take effect on the next step, the same as on the CPU. Tested in Task 6, `tests/engine-parity.js`, which changes a mass and stirs before stepping.
4. **A single group.** With groupCount 1, the matrices are 1 × 1, and the shaders must index them correctly. Tested in Task 6, `tests/engine-parity.js`.
5. **Losing the GPU device mid-run.** The app must fall back to CPU and show `WebGPU lost, using CPU`. The engine's own `destroy()` must not trigger this. Tested in Task 8, `tests/fallback.js`.

---

## File Structure

| File | Responsibility |
|---|---|
| `index.html` | Markup, CSS, and one `<script type="module" src="js/main.js">`. |
| `js/sim.js` | Settings `state`, `rules`, `world`, `pointer`, constants, `PALETTE`, rule regimes, seeding, `gridDims`. |
| `js/camera.js` | `camera`, `view`, `fitCamera`, `screenToWorld`. |
| `js/input.js` | Mouse pan, wheel zoom, shift-drag stir, touch gestures. |
| `js/ui.js` | Tweakpane panel, engine switch, matrices, readout, bottom sheet. |
| `js/cpu-engine.js` | Counting-sort CPU step and Canvas 2D drawing behind the engine interface. |
| `js/gpu-engine.js` | Device setup, buffers, pipelines, step encoding, rendering, readback. |
| `js/gpu-shaders.js` | WGSL source strings, exported by name. |
| `js/main.js` | Startup, engine selection and fallback, frame loop, readout timing, `window.__sim`. |
| `tests/*.js` | Browser tests, one file per task as listed. |
| `bench.js` | Seeded step benchmark for both engines. |

### Shared types (used by every task)

```js
// Colony: one engine-independent snapshot of particles.
// { n: number, px: Float32Array, py: Float32Array,
//   vx: Float32Array, vy: Float32Array, kind: Uint8Array }  // kind = group index

// Engine interface, implemented by cpu-engine.js and gpu-engine.js:
// name: 'cpu' | 'webgpu'
// load(colony: Colony): void            // copies; allocates for colony.n
// setGrid(): void                       // reads gridDims(); reallocates cell storage
// step(): void                          // one fixed step; GPU records into the frame's encoder
// draw(frame: { trailAlpha: number, bg: [r,g,b] (0-255) }): void  // reads camera, view, pointer; GPU submits
// resize(): void                        // reads view {w, h, dpr}; sizes its own canvas
// flush(): Promise<void>                // GPU: submit pending work, await onSubmittedWorkDone
// readParticles(): Promise<Colony>      // copy of current particles, in engine order
// destroy(): void
```

`window.__sim` is the test hook API, defined in Task 1 and kept stable from then on:

```js
// state, rules, camera, pointer
// newColony(): void            // new rules + masses + weights + particles, same as the button
// applyDynamics(): void        // after changing state.reach/spaceSize: update world, setGrid, fitCamera
// stepN(n: number): void       // engine.step() n times
// particles(): Promise<Colony>
// engine: current engine (getter)                         [from Task 4]
// setEngine(name): Promise<boolean>                       [from Task 4]
// grid(): Promise<{ cellStart: Uint32Array, sorted: Colony }>   [WebGPU only, from Task 5]
// loseGpu(): void              // test only: device.destroy() without the intentional flag  [Task 8]
```

---

### Task 1: Test harness and CPU baseline checksum

This captures the CPU engine's exact output before any refactoring, so later tasks can prove the arithmetic didn't change.

**Files:**
- Modify: `index.html` (the `window.__sim` line, currently line 944)
- Create: `tests/cpu-checksum.js`

**Interfaces:**
- Produces: `window.__sim.stepN(n)`, `window.__sim.particles()`, `window.__sim.rules`, `window.__sim.applyDynamics()`, with the signatures in Shared types. In this task, `rules` is `{ near: ruleNear, far: ruleFar, mass: groupMass, weight: groupWeight }` built at read time with a getter. `particles()` resolves to copies of the current `px, py, vx, vy, sp` as a Colony. `applyDynamics()` sets `WORLD_W`/`WORLD_H` from `state.spaceSize`, then calls `buildGrid()` and `fitCamera()`.

- [ ] **Step 1: Write `tests/cpu-checksum.js`.** It seeds with mulberry32 (`0xC0FFEE`, the same function as `bench.js`) by swapping `Math.random` around `newColony()`. It uses groupCount 5, population 5000, reach 35, space 1600, momentum 0.75, sets `state.paused = true`, calls `stepN(200)`, then hashes the result.

```js
// FNV-1a over the raw bytes of px, py, vx, vy, then kind, in that order
const expected = 'FILL_IN_FROM_STEP_3';
return { pass: hash === expected, hash, n: colony.n };
```

- [ ] **Step 2: Add the hook members to `index.html`** as described under Interfaces.

- [ ] **Step 3: Record the baseline.** Start the server, then run `playwright-cli run-code --filename=tests/cpu-checksum.js`. The result shows `"pass":false` with a `hash`. Paste that hash into `expected`, then run the test twice more. Expected: `"pass":true` both times, which proves the run is deterministic.

- [ ] **Step 4: Commit.**

```bash
git add index.html tests/cpu-checksum.js
git commit -m "Add test hook and CPU checksum baseline"
```

---

### Task 2: Move the script into modules and extract `sim.js`, `camera.js` and `cpu-engine.js`

**Files:**
- Modify: `index.html`. The inline module script is replaced by `<script type="module" src="js/main.js"></script>`.
- Create: `js/main.js`, `js/sim.js`, `js/camera.js`, `js/cpu-engine.js`
- Modify: `bench.js`. Replace `sim.buildGrid(); sim.fitCamera();` with `sim.applyDynamics();`.

**Interfaces:**
- Consumes: the Task 1 hook.
- Produces:
  - `js/sim.js` exports: `state`, `rules = { near, far, mass, weight }` (one object whose fields are reassigned), `world = { w, h }`, `pointer = { active, x, y }`, the constants listed in Global Constraints, `PALETTE`, `RULE_MODES`, `RULE_MODE_KEYS`, `MASS_MIN`, `MASS_MAX`, `WEIGHT_MIN`, `WEIGHT_MAX`, `CPU_MAX_POP = 50000`, `GPU_MAX_POP = 1000000`, `rnd(a, b)`, `makeRules(count)`, `initMass(count)`, `initWeights(count)`, `seedColony(n): Colony`, `scatterColony(colony): void` (new positions, zeroed velocity, same kinds), and `gridDims(): { cellSize, cols, rows }`.
  - `js/camera.js` exports `camera = { cx, cy, zoom }`, `view = { w, h, dpr }` (dpr capped at 2 as today), `fitCamera()` and `screenToWorld(sx, sy): { x, y }`.
  - `js/cpu-engine.js` exports `createCpuEngine(canvas: HTMLCanvasElement): Engine`.

- [ ] **Step 1: Run the checksum and gesture tests to confirm the starting state.** Run `playwright-cli run-code --filename=tests/cpu-checksum.js`. Expected: `"pass":true`. Also restore the earlier gesture test as `tests/gestures.js`, which was missing. It covers one-finger stir, two-finger pan, pinch anchoring, the leftover finger, pointercancel, and mouse drag, shift-drag and wheel. Its pan assertion must compare zoom within `1e-9`, not with `===`. Expected: `"pass":true`.

- [ ] **Step 2: Move the inline script into `js/main.js` without changes.** Put `<script type="module" src="js/main.js">` in `index.html`. Run both tests. Expected: `"pass":true`.

- [ ] **Step 3: Extract `js/sim.js`** with the exports above. `seedColony` replaces `seedParticles`, and `newColony` in `main.js` now does `makeRules`, `initMass`, `initWeights`, `seedColony`, then `engine.load(colony)`, then the UI refresh. Keep the random-call order from Global Constraints. Rename `sp` to `kind`, `groupMass` to `rules.mass`, `groupWeight` to `rules.weight`, and `ruleNear`/`ruleFar` to `rules.near`/`rules.far` at module level. Hot-loop locals may stay short.

- [ ] **Step 4: Extract `js/cpu-engine.js`** behind the Engine interface. Move the current `step()` and `draw()` bodies in unchanged except for the renames. The engine owns `px`, `py`, `vx`, `vy`, `kind`, `fx`, `fy`, the ping-pong buffers, `cellOf`, `cellStart` and `cursor`. `load` copies the colony in. `readParticles` resolves to copies. `flush` resolves immediately. `resize` reads `view` from `js/camera.js`. `draw` takes the background color from its argument instead of calling `getComputedStyle`.

- [ ] **Step 5: Cache the background color in `main.js`.** Read `--bg` once at startup and again on `matchMedia('(prefers-color-scheme: dark)')` change events. Pass it into `draw`.

- [ ] **Step 6: Run the tests.** Run `tests/cpu-checksum.js` and `tests/gestures.js`. Expected: `"pass":true` for both.

- [ ] **Step 7: Commit.**

```bash
git add index.html js bench.js tests/gestures.js
git commit -m "Split app into modules; extract sim state, camera and CPU engine"
```

---

### Task 3: Extract `input.js` and `ui.js`, and add the canvas layer

**Files:**
- Create: `js/input.js`, `js/ui.js`, `tests/canvas-size.js`
- Modify: `js/main.js`, `index.html`. Wrap the canvas in `<div class="canvas-layer" id="canvasLayer">` and move `touch-action: none` and the cursor styles from `canvas` onto `.canvas-layer`.

**Interfaces:**
- Produces:
  - `js/input.js` exports `attachInput(layer: HTMLElement): void`. Listeners go on the layer, with move, up and cancel on `window` as today, and the cursor is set on the layer.
  - `js/ui.js` exports `buildUI(handlers): { refreshMatrix(): void, refreshPhysiology(): void, setReadout({ frameMs, fps, population, generation }): void }`. `handlers` is `{ onNewColony, onScatter, onPopulation, onRatio, onDynamics, onPhysioRandomize }`. The engine handlers are added in Task 8.
  - `main.js` resizes from a `ResizeObserver` on `#canvasLayer`. On each change it sets `view.w` and `view.h` from the layer's box, skips the update when either is 0, then calls `engine.resize()`.

- [ ] **Step 1: Write `tests/canvas-size.js`.** It sets the stage's `bottom` style to `45%`, waits 300 ms, resets it, and waits again. Each measurement uses the active canvas.

```js
const skew = (c) => (c.width / c.height) / (c.getBoundingClientRect().width / c.getBoundingClientRect().height);
return { pass: [before, shrunk, restored].every(s => Math.abs(s - 1) < 0.01), before, shrunk, restored };
```

- [ ] **Step 2: Run it before the extraction.** Run `playwright-cli run-code --filename=tests/canvas-size.js`. Expected: `"pass":true`, because the observer is already on the canvas today.

- [ ] **Step 3: Extract the two modules and add the layer** as described under Interfaces.

- [ ] **Step 4: Run all four tests.** Run `cpu-checksum`, `gestures` and `canvas-size`. Expected: `"pass":true` for each. Also take a manual look in Chromium with the iPhone 15 emulation (`playwright-cli open --device="iPhone 15"`). The bottom sheet should open and close, and the Dynamics and Physiology folders should start collapsed. Save the screenshot to `screenshots/modules-mobile.png`.

- [ ] **Step 5: Commit.**

```bash
git add index.html js tests/canvas-size.js
git commit -m "Extract input and UI modules; observe a canvas layer"
```

---

### Task 4: GPU engine skeleton: device, buffers, load and readback

**Files:**
- Create: `js/gpu-engine.js`, `js/gpu-shaders.js` (empty exports for now), `tests/gpu-roundtrip.js`
- Modify: `js/main.js`, `index.html`. Add `<canvas id="poolGpu" hidden>` inside `#canvasLayer`.

**Interfaces:**
- Consumes: `Colony`, `gridDims()`, `view`.
- Produces:
  - `createGpuEngine(canvas): Promise<{ ok: true, engine: Engine } | { ok: false, reason: string }>`. It never throws. When `navigator.gpu` is missing, or `requestAdapter()` returns null, or `requestDevice()` fails, it resolves with `ok: false`.
  - The engine exposes `device` for test use only.
  - Particle buffer layout: 24 bytes per particle. Bytes 0–7 are `pos: vec2<f32>`, bytes 8–15 are `vel: vec2<f32>`, bytes 16–19 are `kind: u32`, and bytes 20–23 are padding. There are two storage buffers, `particlesA` (the integration output, also used for drawing) and `particlesB` (sorted).
  - `main.js` adds `setEngine(name): Promise<boolean>` and the `engine` getter to the hook. `setEngine` creates the engine on first use, starts a fresh colony with the current rules (`seedColony(state.population)`, then `load`), un-hides that engine's canvas, hides the other one, and calls `resize()`. It resolves to `false` if the engine is unavailable. `draw` and `step` can be no-ops at this point.

- [ ] **Step 1: Probe the test browser.** Run `playwright-cli open http://localhost:8934/index.html`, then `playwright-cli --raw eval "navigator.gpu ? navigator.gpu.requestAdapter().then(a => !!a) : false"`. Expected: `true`. If it's `false`, try `playwright-cli open --browser=chrome`, which uses the installed Chrome. Write down which command works at the top of `tests/gpu-roundtrip.js` as a comment. If neither works, stop and ask Philip.

- [ ] **Step 2: Write `tests/gpu-roundtrip.js`.** It seeds a colony, calls `await __sim.setEngine('webgpu')`, then reads back immediately with no steps in between. To compare exactly, it builds a Colony `c` from mulberry32 values in the test, then calls `__sim.engine.load(c)` and `const r = await __sim.engine.readParticles()`.

```js
const same = (a, b) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
return { pass: r.n === c.n && ['px','py','vx','vy','kind'].every(k => same(r[k], c[k])) };
```

Use n = 1001.

- [ ] **Step 3: Run it.** Expected: it fails because `setEngine` isn't defined yet.

- [ ] **Step 4: Implement** `createGpuEngine` with `load`, `readParticles` (flush, copy `particlesA` to a `MAP_READ` staging buffer, map and decode), `flush`, `destroy`, and `setEngine` in `main.js`. `load` reallocates buffers only when `n` grows beyond the current capacity.

- [ ] **Step 5: Run it.** Run `tests/gpu-roundtrip.js` and `tests/cpu-checksum.js`. Expected: `"pass":true` for both.

- [ ] **Step 6: Commit.**

```bash
git add index.html js tests/gpu-roundtrip.js
git commit -m "Add GPU engine skeleton with load and readback"
```

---

### Task 5: GPU binning, prefix sum and scatter

**Files:**
- Modify: `js/gpu-engine.js`, `js/gpu-shaders.js`
- Create: `tests/gpu-sort.js`

**Interfaces:**
- Produces:
  - Buffers: `cellCount: array<atomic<u32>>` (numCells entries), `cellStart: array<u32>` (numCells + 1 entries, with the last one equal to n), `blockSums`, `cellOf: array<u32>` (n entries), and `rank: array<u32>` (n entries). There's also a `params` uniform carrying world size, `cellSize`, `invCellSize`, `cols`, `rows`, `n`, `groupCount`, `reach`, `collisionR`, `mid`, `momentum`, `forceScale`, the wall constants and the stir state. Field order is the implementer's choice.
  - `setGrid()` asserts `cols * rows <= 512 * 512` and reallocates the cell buffers.
  - Particle passes use `@workgroup_size(64)`, dispatch `ceil(n / 64)` workgroups, and return early when the thread index is `>= n`.
  - The hook adds `grid()`. It returns `cellStart` and the decoded `particlesB` after a flush.
  - In this task, `step()` records clear, bin, scan and scatter only. The force pass comes in Task 6.

- [ ] **Step 1: Write `tests/gpu-sort.js`.** For each of three cases, it switches to WebGPU, reads `before = await particles()`, calls `stepN(1)`, then reads `{cellStart, sorted} = await grid()`. The cases are:
  - n = 1001 at the default grid
  - n = 5000 with space 6000 and reach 15, which gives 90,000 cells
  - n = 200,000 at the default grid

```js
// cellIndex = same clamped formula as the CPU engine, using gridDims()
ok &&= cellStart[numCells] === n;
for (let c = 0; c < numCells; c++) for (let i = cellStart[c]; i < cellStart[c+1]; i++)
  ok &&= cellIndex(sorted.px[i], sorted.py[i]) === c;
ok &&= multisetEqual(before, sorted);   // compare sorted lists of (px,py,vx,vy,kind) bit patterns
return { pass: ok, cases };
```

- [ ] **Step 2: Run it.** Expected: it fails because `grid` isn't defined.

- [ ] **Step 3: Write the shaders and passes.**
  - **Bin:** `cellOf[i] = cell`, `rank[i] = atomicAdd(&cellCount[cell], 1u)`.
  - **Scan:** a two-level exclusive scan. Each workgroup of 256 threads scans 512 counts and writes its block total. A single workgroup scans the block totals, and a third pass adds each block's offset. The last entry of `cellStart` is n.
  - **Scatter:** `particlesB[cellStart[cellOf[i]] + rank[i]] = particlesA[i]`.
  - `encoder.clearBuffer(cellCount)` runs before each step's compute pass.

- [ ] **Step 4: Run it.** Expected: `"pass":true` for all three cases.

- [ ] **Step 5: Commit.**

```bash
git add js tests/gpu-sort.js
git commit -m "GPU binning, prefix sum and scatter into cell order"
```

---

### Task 6: GPU force and integrate pass

**Files:**
- Modify: `js/gpu-engine.js`, `js/gpu-shaders.js`
- Create: `tests/engine-parity.js`

**Interfaces:**
- Consumes: the `params` uniform from Task 5. Storage buffers `near` and `far` (`array<f32>`, groupCount² entries) and `mass` (`array<f32>`, groupCount entries).
- Produces: one thread per sorted index `i` reads `particlesB` and writes `particlesA[i]`. The first `step()` of each frame uploads `params`, `rules.near`, `rules.far`, `rules.mass` and the `pointer` state.

- [ ] **Step 1: Write `tests/engine-parity.js`.** For each case, it builds a seeded colony and runs CPU `stepN(20)` to get nonzero velocities, then reads snapshot `S`. It loads `S` into the CPU engine and calls `stepN(1)`, reading `cpu`. It then switches to WebGPU, loads `S`, calls `stepN(1)` and reads `gpu`. Right after taking `S`, and once only, it sets `rules.mass[0] *= 1.5` and `Object.assign(__sim.pointer, { active: true, x: 800, y: 800 })`, so both single steps use the changed mass and the active stir. The cases are:
  - groupCount 5, n = 800, space 1600
  - groupCount 1, n = 800, space 1600

```js
// match each gpu particle to the cpu particle of the same kind with the nearest position
// (n ≤ 800, so an O(n²) search is fine); require a one-to-one match
return { pass: oneToOne && maxPosErr < 1e-3 && maxVelErr < 1e-3, maxPosErr, maxVelErr };
```

- [ ] **Step 2: Run it.** Expected: it fails, since positions are unchanged on the GPU, and `maxVelErr` is large.

- [ ] **Step 3: Implement the force pass.** For each of the 3 × 3 cells around the particle's own, clamped to the grid, loop over `j` in `[cellStart[c], cellStart[c+1])`. Skip pairs where `d2 > reach²` or `d2 < 0.0001`. Use the CPU kernel exactly: collision ramp `d * invCol - 1`, near band `t = (d - col) * invMidSpan` and `tri = 1 - abs(2t - 1)`, far band likewise with `mid` and `invFarSpan`, all using the matrix row `kind_i * groupCount + kind_j`. Accumulate `dd * (f * invD)`. Then apply, in the CPU engine's order: stir (only when `d2b < R²` and `d2b > 1`, as `vel += (-uy, ux) * (STIR_STRENGTH / mass) * falloff`), `vel = (vel + force * FORCE_SCALE / mass) * momentum`, the four wall checks using `pos + vel`, the clamp to `[2, world - 2]`, and the inelastic edge stop.

- [ ] **Step 4: Run it.** Run `tests/engine-parity.js` and `tests/gpu-sort.js`. Expected: `"pass":true` for both.

- [ ] **Step 5: Commit.**

```bash
git add js tests/engine-parity.js
git commit -m "GPU force and integrate pass matching the CPU kernel"
```

---

### Task 7: GPU drawing, trails and resize

**Files:**
- Modify: `js/gpu-engine.js`, `js/gpu-shaders.js`, `tests/canvas-size.js` (run it for both engines)
- Create: `tests/gpu-render.js`

**Interfaces:**
- Consumes: `camera`, `view`, `pointer`, `PALETTE`, and the `draw` argument `{ trailAlpha, bg }`.
- Produces: `draw()` records the render passes and submits the frame's command buffer, including any steps recorded since the last submit. The canvas is configured with `navigator.gpu.getPreferredCanvasFormat()`, `alphaMode: 'opaque'` and usage `RENDER_ATTACHMENT | COPY_DST`. The trail texture uses the same format and is recreated in `resize()`, which is never called with a zero size.

- [ ] **Step 1: Write `tests/gpu-render.js`.** It installs `device.addEventListener('uncapturederror', e => window.__gpuErrors.push(...))` through the engine's `device`. It switches to WebGPU, lets 60 frames run, resizes the viewport to 852 × 393 and back to 393 × 659 (the iPhone landscape and portrait sizes), and lets 60 more frames run. It reads the canvas center pixel by drawing the GPU canvas into a 2D canvas.

```js
return { pass: window.__gpuErrors.length === 0 && pixelIsNotBlank, errors: window.__gpuErrors };
```

- [ ] **Step 2: Run it.** Expected: it fails, because the canvas is blank.

- [ ] **Step 3: Implement drawing.** Each frame:
  - **Fade:** a full-screen triangle blends the background color at alpha `1 - trailAlpha` over the trail texture, using `src-alpha` and `one-minus-src-alpha` with `loadOp: 'load'`.
  - **Dots:** instanced quads, six vertices per instance, with no vertex buffers. Each reads `particlesA[instance]`. The on-screen radius in device pixels is `max(1.6 * camera.zoom * view.dpr, 0.75)`, with a one-pixel soft edge in the fragment shader. Colors come from a `PALETTE` uniform indexed by `kind % 6`.
  - **Stir ring:** drawn into the trail texture while `pointer.active`, at radius `STIR_RADIUS`, in color `rgba(140,140,140,0.35)`, one CSS pixel wide. Like the CPU engine, the ring leaves a trail.
  - **Present:** `copyTextureToTexture` from the trail texture to the current canvas texture.

- [ ] **Step 4: Run it.** Run `tests/gpu-render.js` and run `tests/canvas-size.js` with WebGPU active. Expected: `"pass":true` for both. Save `screenshots/gpu-desktop.png` and `screenshots/cpu-desktop.png` at the same seed and zoom 1, and compare them by eye. The dot size, colors and trails should look alike.

- [ ] **Step 5: Commit.**

```bash
git add js tests/gpu-render.js tests/canvas-size.js
git commit -m "GPU drawing with trails, stir ring and resize"
```

---

### Task 8: Engine switch, fallback, population limits and readout

**Files:**
- Modify: `js/main.js`, `js/ui.js`, `js/gpu-engine.js`, `index.html` (readout markup)
- Create: `tests/ui-switch.js`, `tests/fallback.js`

**Interfaces:**
- Consumes: `setEngine` from Task 4.
- Produces:
  - `state.engine` holds `'cpu' | 'webgpu'`. `buildUI` gains the handlers `onEngine(name)` and `setEngineAvailability(available: boolean, note: string)`. The latter disables the switch and shows the note as a read-only line under it.
  - The population binding is rebuilt with max `GPU_MAX_POP` or `CPU_MAX_POP` whenever the engine changes. Before a switch to CPU, the population is clamped to 50,000.
  - The GPU engine accepts an `onLost(reason)` callback. It's called from `device.lost` unless the engine's own `destroy()` set its intentional flag. `main.js` handles it by switching to CPU and calling `setEngineAvailability(false, 'WebGPU lost, using CPU')`.
  - The hook adds `loseGpu()`, which calls `engine.device.destroy()` directly.
  - The readout gains `Frame` and `FPS` stats. The value is the mean `requestAnimationFrame` interval over the last 500 ms, refreshed every 500 ms.

- [ ] **Step 1: Write `tests/ui-switch.js`.** It covers startup, switching to CPU with a large colony, and switching back.

```js
// on load: __sim.engine.name === 'webgpu'
// snapshot rules (near, far, mass, weight copies); state.population = 200000; newColony(); snapshot rules again
// await setEngine('cpu'): engine.name === 'cpu', state.population === 50000, (await particles()).n === 50000,
//   rules unchanged element-wise, positions differ from the GPU colony's first 100 particles
// await setEngine('webgpu'): engine.name === 'webgpu', (await particles()).n === state.population
// readout: document.getElementById('frameStat').textContent matches /\d+(\.\d)? ms/
```

- [ ] **Step 2: Write `tests/fallback.js`.** Before navigating, it runs `page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined }))`. It expects `engine.name === 'cpu'`, the engine select disabled, and the note text `WebGPU unavailable`. In a second scenario without the init script, it loads normally, calls `__sim.loseGpu()` and waits 500 ms. It expects `engine.name === 'cpu'` and the note `WebGPU lost, using CPU`.

- [ ] **Step 3: Run both tests.** Expected: they fail.

- [ ] **Step 4: Implement** the switch, the availability note, rebuilding the population binding with its clamp, the device-loss path, and the readout stats.

- [ ] **Step 5: Run the full suite.** Run `cpu-checksum`, `gestures`, `canvas-size`, `gpu-roundtrip`, `gpu-sort`, `engine-parity`, `gpu-render`, `ui-switch` and `fallback`. Expected: `"pass":true` for each.

- [ ] **Step 6: Commit.**

```bash
git add index.html js tests/ui-switch.js tests/fallback.js
git commit -m "Engine switch with fallback, device-loss handling and frame readout"
```

---

### Task 9: Benchmark both engines and run the device checklist

**Files:**
- Modify: `bench.js`

**Interfaces:**
- Consumes: `__sim.setEngine`, `stepN`, `engine.flush`, `applyDynamics`.
- Produces: `bench.js` returns `[{ engine, n, avgStepMs }]` for these configurations: `cpu` at 50,000, and `webgpu` at 50,000, 200,000 and 1,000,000. All use seed `0xC0FFEE` and the current dynamics: groupCount 5, reach 35, momentum 0.75, space 1600 (6000 for the 1,000,000 run), timeScale 1. Each configuration runs a warm-up of `stepN(10)` and `await flush()`, then times `stepN(240)` plus `await flush()`. `window.__prof` is removed.

- [ ] **Step 1: Rewrite `bench.js`** as described, then run it with `playwright-cli run-code --filename=bench.js`. Expected: four rows with finite `avgStepMs`. CPU at 50,000 should land near the recorded 53–55 ms.

- [ ] **Step 2: Record the numbers** in the commit message, using the `e91d3d0` commit as the format.

- [ ] **Step 3: Desktop checklist.** In Chrome on macOS at `http://localhost:8934`: switch engines back and forth, check trails at Trail 0.13 and 0.70, pan, zoom, shift-stir, reach 15 with space 6000 in WebGPU, and population 1,000,000. Save screenshots of each engine to `screenshots/`.

- [ ] **Step 4: Commit.**

```bash
git add bench.js
git commit -m "Benchmark CPU and WebGPU engines"
```

- [ ] **Step 5: Ask Philip to check his iPhone 16 Pro** in Safari and in Chrome after he merges or serves the branch: both engines, touch stir, two-finger pan and pinch, and the bottom sheet. Don't merge to `main` or push without his go-ahead.

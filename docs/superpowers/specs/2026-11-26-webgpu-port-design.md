# Tidepool WebGPU port: design

Date: 2026-11-26
Branch: `webgpu`, forked from `main` at `28a83d3`. The `orientation-wip` branch is out of scope.

## Intent

Tidepool is a particle-life simulation in a single HTML file. Physics runs on the CPU with a counting-sort spatial grid, and drawing uses Canvas 2D. This project adds a WebGPU engine that runs the same simulation on the GPU, and keeps the CPU engine as a fallback.

Why: the project is for Philip's portfolio and for fun. WebGPU is meant to become the foundation for future features, which need far more particles than the CPU can handle. Later, the CPU version may be deployed somewhere else as the "before", while new features go into a WebGPU-only build. For now both engines live in one app behind a toggle, so the before/after comparison is visible in the app itself.

The JavaScript also gets reorganized for readability as part of this work.

## Goals

1. **WebGPU engine with the same physics.** It uses the same forces, distance bands, collision repulsion, group masses, damping, walls, edge clamping and stir as the CPU engine. The CPU engine's code is the reference.
2. **Everything stays on the GPU.** Binning, sorting, forces, integration and drawing all run on the GPU. Particle data never comes back to the CPU during normal running.
3. **Engine switch in the control panel.** Choices are CPU and WebGPU. Switching starts a fresh colony with the same settings: the same affinity matrices, group masses, population ratios and dynamics settings, with newly seeded particle positions.
4. **CPU fallback.** If WebGPU isn't available, or the adapter or device request fails, the app runs the CPU engine. The switch is disabled, with a short note explaining why. If the GPU device is lost while running, the app falls back to the CPU engine the same way.
5. **Visible before/after.** The readout shows frame time and frames per second for the active engine.
6. **Higher population limit in WebGPU mode.** See "Population limits".
7. **Readable code.** The single file is split into native ES modules, with clearer names and organization. There's still no build step.
8. **Nothing existing regresses.** Desktop and mobile behavior stay as they are: the bottom-sheet controls, touch gestures, ResizeObserver sizing, trails, pan, zoom, stir, the matrices and the readout.

## Non-goals

- Carrying a running colony across an engine switch. That may come later.
- The orientation feature, and any other new simulation features.
- Bit-identical results between the two engines. The GPU sums forces in a different order, and its atomic operations make the order within each cell vary between runs.
- A WebGL fallback. Without WebGPU, the CPU engine is the fallback.
- Fixing known small bugs outside this scope. The trail slider at its maximum never clears the canvas. The palette caps the colony at six groups. Both behave the same in both engines.

## Anti-goals

These would make the work a failure even if the GPU engine technically ran:

- **The CPU engine changes behavior or slows down.** It's the "before", so the refactor must leave its arithmetic untouched. See "Verification".
- **Adding a build step** or a bundler.
- **Using a library for the GPU work,** such as three.js. The compute passes are the part worth showing, so they're written directly against the WebGPU API.
- **The two engines drift apart in physics.** Example: different force curves, wall behavior or stir strength.

## Constraints

- **Hosting.** The site is static on GitHub Pages. The deploy workflow uploads the whole repository and only deploys `main`. The `webgpu` branch isn't live until it's merged.
- **Libraries.** Tweakpane 4.0.5 stays, imported from the jsDelivr CDN as it is today.
- **Local development needs a server.** Native ES modules can't be loaded from a `file://` URL in Chrome. During development the app has to be served, for example with `python3 -m http.server`, instead of opening `index.html` directly from disk.
- **Grid size.** Cells are `max(20, reach)` units wide and the world is at most 6,000 units on a side, so there are at most 300 × 300 = 90,000 cells. The GPU prefix sum may rely on this bound.
- **Browser support.** WebGPU runs in current Chrome and Edge on desktop and Android, and in Safari 26 on macOS and iOS. Chrome on iOS uses Safari's engine, so it follows Safari. Firefox support is partial, so Firefox users may get the CPU fallback.
- **Two canvases.** A canvas can only ever have one kind of drawing context. The CPU engine and the WebGPU engine each get their own canvas, stacked in the same place, with only the active one visible.

## Approaches considered

1. **Everything on the GPU. Chosen.** Each step runs a chain of compute passes: binning with atomic counters, a prefix sum, a scatter into cell order, and a combined force-and-integrate pass. A render pass then draws the particles straight from the GPU buffer. This scales to hundreds of thousands of particles and gives future features a clean base.
2. **All-pairs on the GPU, with no grid.** This is the simplest to write. It was rejected because the work grows with the square of the particle count, so it falls behind the CPU grid at around 50,000 particles, which defeats the purpose of the port.
3. **CPU sorts, GPU computes forces.** This shares the most code with today's engine. It was rejected because particle data would be copied to the GPU and back every frame, and waiting on the asynchronous readback would likely make it slower than either pure version.

## Design

### Module layout

`index.html` keeps the markup and CSS and loads one entry module. The rest is split by responsibility. The names below are a proposal, and the builder may adjust them.

- `js/main.js`: startup, engine selection, the frame loop and the readout timing.
- `js/sim.js`: shared simulation state and settings, the palette, constants, affinity-matrix generation for both regimes, masses and ratios, and particle seeding.
- `js/camera.js`: camera state and the conversions between screen and world coordinates.
- `js/input.js`: mouse pan, wheel zoom, shift-drag stir and touch gestures.
- `js/ui.js`: Tweakpane wiring, the engine switch, the affinity matrices, the readout and the mobile bottom sheet.
- `js/cpu-engine.js`: today's counting-sort physics step and Canvas 2D drawing, moved as-is.
- `js/gpu-engine.js`: WebGPU device setup, buffers, pipelines and per-frame command encoding.
- WGSL shaders, either as `.wgsl` files fetched at startup or as template strings in a JavaScript module. Builder's call.
- `bench.js` stays at the repository root and is updated as described in "Verification".

### Engine interface

Both engines implement the same small interface, so the main loop and the UI never check which engine is running. A sketch:

- `init()` prepares the engine. For WebGPU this requests the adapter and device. It reports failure instead of throwing, so the caller can fall back.
- `load(colony)` takes freshly seeded particles plus the grid dimensions and allocates whatever it needs.
- `step()` advances the simulation by one fixed step.
- `draw(view)` draws a frame, given the camera, trail strength, background color and stir indicator.
- `resize(width, height)` responds to canvas size changes.
- `destroy()` releases GPU resources.

The engine reads affinity matrices, masses and dynamics settings from the shared state at every step. Slider changes therefore take effect immediately in both engines, just as `groupMass` edits do today. For the WebGPU engine, this means uploading the small per-step parameters every step: the matrices, masses and settings add up to well under 1 KB.

The main loop still calls `step()` `timeScale` times per frame using the existing accumulator. The WebGPU engine records all of those steps into a single command buffer per frame.

### Switching engines and colony handling

- **Switching.** The shared seeding function seeds a new colony with the current settings and loads it into the newly chosen engine. The matrices, masses and ratios stay the same. The previous engine is destroyed, or kept idle, as the builder prefers.
- **Default engine.** WebGPU when it's available, CPU otherwise. This is a call made in this design.
- **Changes that require reseeding.** New colony, the population slider, the ratio sliders and the Physiology Randomize button reseed on the CPU and load the result into the active engine.
- **Scatter.** It reseeds positions and zeroes velocities without changing particle groups, then reloads.
- **Reach and space.** These change the grid dimensions, so the active engine reallocates its cell buffers.

### Population limits

- The CPU engine keeps its current maximum of 50,000.
- In WebGPU mode the population slider goes up to 1,000,000. The slider's maximum changes when the engine switches.
- Switching to the CPU engine with more than 50,000 particles clamps the population to 50,000 before seeding the fresh colony.

### The GPU step, in passes

The per-step parameters, matrices and masses come from a uniform buffer and small storage buffers. Particle state is position, velocity and group. It lives in two buffers: an "unsorted" buffer, which receives each step's integration output, and a "sorted" buffer, which holds the particles in cell order.

1. **Clear.** Zero the per-cell count buffer.
2. **Bin.** One thread per particle reads the unsorted buffer. It computes the particle's cell with the same clamped formula the CPU engine uses. It then performs `atomicAdd` on that cell's count and keeps the returned value as the particle's rank within its cell. The cell index and rank are stored per particle.
3. **Prefix sum.** An exclusive scan of the counts gives each cell's starting index. With 90,000 cells at most, a two-level scan is enough: each workgroup scans its block, the block totals are scanned in a single workgroup, and the results are added back.
4. **Scatter.** Each particle is copied to the sorted buffer at its cell's start index plus its rank. The order within a cell depends on atomic ordering, which is acceptable.
5. **Force and integrate.** One thread per sorted particle scans its own cell and the eight around it, using the start indices from step 3. It accumulates only its own force.
   - The pair force uses exactly the CPU engine's kernel: the same collision ramp, the same triangular near and far bands, the same cutoffs, and the particle's own row of the affinity matrices.
   - The CPU engine's half-stencil does not carry over. It works by adding force to both particles of a pair, and the GPU has no atomic float addition. Instead, each pair is evaluated once from each side. Each side's own row determines the force on it, so the physics is identical.
   - The thread then applies the stir, the mass-scaled integration, damping, the walls, the edge clamp and the inelastic edge stop, in the same order and with the same formulas as the CPU engine.
   - It writes the result to the unsorted buffer at its sorted index. The particles therefore stay in cell order from one step to the next, as the CPU engine's physical reordering does.

Because every thread reads from the sorted buffer and writes to the other one, all forces in a step come from the same snapshot of positions, just as on the CPU.

### GPU drawing and trails

- **Particles.** Each particle is drawn as an instanced quad read straight from the particle buffer. The vertex shader applies the camera transform. The fragment shader cuts the quad into a soft-edged round dot with the same world-space radius as the CPU engine, 1.6 units, and colors it from the palette by group.
- **Minimum dot size.** At low zoom a 1.6-unit dot is smaller than a pixel. Canvas 2D fades such dots out. The GPU engine keeps them at least about one device pixel across so they don't flicker or disappear. Exact tuning is the builder's call, as long as the look at normal zoom matches the CPU engine.
- **Trails.** A WebGPU canvas doesn't keep the previous frame, so trails accumulate in an offscreen texture the size of the canvas. Each frame does three things. It draws a full-screen pass that blends the background color over the texture at the same opacity the CPU engine uses, one minus the trail setting. It draws the particles onto the texture. Then it copies the texture to the canvas. Resizing recreates the texture.
- **Stir indicator.** The circle shown while stirring is drawn in both engines.

### Background color

Both engines get the background color from the shared state. It's read from the `--bg` CSS variable at startup and again whenever the color scheme changes, instead of on every frame as now. This is a call made in this design.

### Readout

The readout adds frame time and frames per second, measured from the interval between animation frames and smoothed over about half a second. This measures both engines the same way. Simply timing the JavaScript of a GPU step would only measure command recording, not the GPU work itself.

GPU timestamp queries, where the browser supports them, are optional extra detail. They're the builder's call.

## Verification

1. **The CPU refactor is bit-exact.** Before the refactor, run a seeded colony for a fixed number of steps and record a checksum of all positions and velocities. After moving the CPU engine into its own module, the same seed must give the same checksum.
2. **The GPU sort is correct.** On a seeded colony, read back the GPU's sorted buffer and cell start indices once. Check that each cell's range holds exactly the particles whose positions fall in that cell, and that the counts match a CPU count of the same positions.
3. **The two engines agree on physics.** Load the same small seeded colony into both engines and run one step. Positions and velocities should match within floating-point tolerance. Any difference larger than rounding points to a kernel mismatch.
4. **Benchmark.** `bench.js` measures both engines with the same seed and settings. For the GPU engine, it times a fixed number of steps by waiting for the GPU to finish, using `onSubmittedWorkDone`. Report CPU and GPU at 50,000 particles, and GPU at higher counts such as 200,000 and 1,000,000.
5. **Fallback.** With `navigator.gpu` unavailable or the device request forced to fail, the app runs the CPU engine and the switch is disabled with its note.
6. **Manual check on devices.** Desktop Chrome and Safari, plus Safari and Chrome on Philip's iPhone 16 Pro. Check both engines, switching back and forth, trails, pan, zoom, stir on both mouse and touch, and the bottom sheet.

Running WebGPU in automated browser tests may need a headed browser or extra launch flags. Setting that up is the builder's call.

## Left to the builder

- Buffer layouts, workgroup sizes, and whether to use separate or interleaved particle buffers.
- Whether WGSL lives in `.wgsl` files or JavaScript template strings.
- Exact module names, and how far to rename terse variables. The goal is readability without changing behavior, and hot loops may keep short local names where that reads better.
- Minimum dot-size tuning, and whether to use GPU timestamp queries.
- How the engine switch looks in the panel, within the existing Tweakpane style.

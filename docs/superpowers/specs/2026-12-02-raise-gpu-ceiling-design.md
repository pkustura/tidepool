# Raise the GPU particle ceiling

## Intent

Strong GPUs are held back by a fixed 1,000,000-particle limit. The device
profiler already works out what each device can run (`capsFor`, 15 ms per
settled step), so let it decide, up to what WebGPU itself guarantees. This is
a bonus for good hardware; the share-link refactor comes later.

## Goals

- On WebGPU, the population cap comes from the profiler, up to a ceiling of
  **4,000,000**.
- Big colonies keep the normal density: the largest tank grows from 20,000
  to **40,000** units (about 5M particles at the target density), so the
  profiler, not tank size, is what stops them.
- Share links from big colonies still open (as today, at the receiver's own
  size and the sharer's density).

## Non-goals

- The share-link refactor (scaling, format changes).
- Colonies past 4M (would need 2D dispatch or bigger buffer limits).
- Changes to the CPU engine's 50,000 limit.

## Anti-goals

- A device being offered more than it can run: the caps still apply.
- A first load that hangs a mid-range GPU: auto-size keeps its 6 ms budget
  and its screen-size limit.

## Constraints

- **Why 4,000,000:** it fits WebGPU's default limits, so no device needs to
  request more:
  - dispatch: 4M ÷ 64 = 62,500 workgroups, under the 65,535 limit;
  - particle buffers: 4M × 24 bytes = 96 MB, under the 128 MiB binding limit
    and the 256 MiB buffer limit.
- Share links store the tank size in 16 bits, so 40,000 fits without a
  format change.
- The neighbor grid stays capped at 512 × 512 cells. A bigger tank means
  bigger cells and more neighbors to check per particle. The cost model
  (`cellSizeFor`, `candidates`) already accounts for that, so the caps
  narrow on their own.

## Approaches

- **A. Denser only.** Keep the 20,000 tank and only raise the population
  cap. Past about 1.25M, colonies get more crowded than normal, which changes
  how they behave and uses up the budget sooner.
- **B. Bigger tank (chosen).** Raise the tank ceiling to 40,000 as well, so
  big colonies look like normal ones, only more of them.

## Design

- `sim.js`: `GPU_MAX_POP = 4000000`, and a new `SPACE_MAX = 40000`. Every
  place hard-coding 20,000 for space uses it instead:
  - `SLIDER.spaceSize.max` in calibrate.js;
  - the Space slider and the Randomize-motion clamp in ui.js;
  - the shared-link clamp in main.js;
  - the share decoder.
- `calibrate.js`: `RANGE.webgpu` becomes `[20000, GPU_MAX_POP]`. On first
  load, auto-size is still limited by its 6 ms budget and the screen.
- `share.js`: the decoder accepts population ≤ `GPU_MAX_POP` and space ≤
  `SPACE_MAX`.
- `MIN_ZOOM`: 0.015 → 0.008, so a phone (about 390 px wide) can still fit a
  40,000 tank on screen.
- Tests: update the hard-coded 1M and 20,000 in `calibrate.js`,
  `autosize.js` and `share.js`. Add a check that a strong measured cost
  (planted in the cache):
  - lets the Population cap go past 1M and stop at the profiler's value,
    never past 4M;
  - lets a 2M colony seed, step and draw on WebGPU.

## Left to the builder

- Whether the GPU engine needs anything beyond the defaults, which it
  shouldn't.
- Any other spot that hard-codes 20,000 or 1M and turns up while building.

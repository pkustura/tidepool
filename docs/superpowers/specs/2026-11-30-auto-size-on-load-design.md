# Auto-size the colony on load: short design

Date: 2026-11-30. The probe, cache and fallback were revised in [2026-12-01-device-caps-design.md](2026-12-01-device-caps-design.md).

## Intent

A visitor should see an impressive simulation as soon as the page loads, without the page pushing their device too hard. Today every device gets the same fixed default (50,000 particles in a 4,000-unit space). A strong desktop GPU could show far more, and a weak device could struggle with that much.

## Approaches

1. **Quick calibration on load. Chosen.** Time a few real steps of a throwaway colony on the active engine, then predict the largest population that fits a time budget.
2. **Device tiers from browser hints.** Rejected. The hints are coarse, and Safari exposes almost none of them.
3. **Grow while running.** Rejected. The colony would visibly reseed as it grows, which spoils the first impression.

## Design

**When calibration runs.** At startup, once the engine is chosen (WebGPU, or the CPU fallback), and before the first real colony is seeded. The result is cached in `localStorage` per engine. Later visits use the cache and skip the probe. A **Fit to device** button in the Dynamics folder reruns calibration and applies the result. Switching engines keeps its current behavior and does not recalibrate.

**Probe.**
- The frame loop stays paused.
- Seed a throwaway colony of N₀ particles at the target density: N₀ = 100,000 on WebGPU, 20,000 on CPU.
- Run 3 warm-up steps, waiting for the GPU to finish.
- Time 20 steps on WebGPU or 10 on CPU, again waiting for the GPU to finish.
- This gives t, the time per step.

**Picking the size.**
- **Target density.** Today's default: 50,000 / 4,000² = 0.003125 particles per square unit.
- **Budget.** 6 ms per step, leaving room for drawing at 60 frames per second.
- **Performance limit.** At a fixed density, step time grows about linearly with particle count, so N_perf = N₀ × (6 ms / t) × 0.8. The 0.8 is a safety factor for timing noise and thermal throttling.
- **Screen limit.** Keep the initial view zoomed in at least to 0.08, about where an iPhone sits today at 4,000 units, so structures stay visible. That gives space_max = (shorter canvas side in CSS px − 40) / 0.08, and N_screen = density × space_max².
- **Result.** N = min(N_perf, N_screen), clamped to the engine's range: 10,000–50,000 on CPU, 20,000–1,000,000 on WebGPU, rounded to the nearest 1,000. Space = √(N / density), rounded to the nearest 200 and clamped to the Space slider range.
- **Failure.** If calibration throws, for example from a lost device, keep the static defaults of 50,000 and 4,000.

**Supporting changes.**
- **Space slider maximum** rises from 6,000 to 20,000, so large calibrated tanks fit the slider.
- **Grid cells** grow when needed: `cellSize = max(20, reach, space / 512)`. This keeps the GPU grid at or below 512 × 512 cells, the limit its prefix sum assumes. It changes nothing for spaces up to 10,240, so the CPU checksum test is unaffected.
- **Minimum zoom** drops from 0.05 to 0.015, so the largest tanks still fit on a phone when the user sets them by hand.

**Code.** A new `js/calibrate.js` exports `calibrate(sim)`, which returns `{ population, spaceSize }`. `main.js` calls it at startup and from the Fit button, then applies the result through the existing paths: `applyDynamics` and a seeded colony. The panel sliders are refreshed to show the new values.

## Non-goals

- Recalibrating on every engine switch, or continuously while running.
- Adapting density, reach or the number of groups. Only population and space change.

## Testing

- **Unit test** of the sizing math with fixed timings, in `tests/calibrate.js`: the performance limit, the screen limit, the clamps, the rounding and the failure fallback.
- **Browser test:**
  - A fresh load with storage cleared produces a population and space within range, and the density is within 5% of the target.
  - The result is cached and reused on reload.
  - The Fit button reruns calibration.
  - The existing suite still passes, including the CPU checksum.
- **Manual check** on desktop Chrome and on Philip's iPhone 16 Pro: the load feels quick, and the first view looks dense and alive.

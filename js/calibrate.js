// Auto-size: how big a colony this device should start with.
//
// main.js times a throwaway colony on the active engine (the probe); this
// module turns that one measurement into a population and a space. At a
// fixed density each particle has about the same number of neighbors, so
// step time grows roughly linearly with population and one probe predicts
// the rest. See docs/superpowers/specs/2026-11-30-auto-size-on-load-design.md.

export const TARGET_DENSITY = 0.003125;  // particles per square unit (50,000 in 4,000²)
export const BUDGET_MS = 6;              // per step, leaving room to draw at 60 fps
export const SAFETY = 0.8;               // headroom for timing noise and throttling
export const MIN_VIEW_ZOOM = 0.08;       // keep structures legible in the first view
export const PROBE = {
  cpu:    { n: 20000,  steps: 10 },
  webgpu: { n: 100000, steps: 20 }
};
export const RANGE = {
  cpu:    [10000, 50000],
  webgpu: [20000, 1000000]
};
export const FALLBACK = { population: 50000, spaceSize: 4000 };

const SPACE_MIN = 600, SPACE_MAX = 20000;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const spaceFor = (n) => clamp(Math.round(Math.sqrt(n / TARGET_DENSITY) / 200) * 200, SPACE_MIN, SPACE_MAX);

// The space that holds this engine's probe colony at the target density.
export function probeSpace(engine){
  return spaceFor(PROBE[engine].n);
}

// Largest colony that fits the step budget, capped so the first view
// (fitted to the shorter canvas side) doesn't zoom out past MIN_VIEW_ZOOM.
// Returns null when the measurement is unusable; callers fall back.
export function chooseSize({ engine, probeN, msPerStep, viewMinCss }){
  if (!(Number.isFinite(msPerStep) && msPerStep > 0)) return null;
  const perfN = probeN * BUDGET_MS / msPerStep * SAFETY;
  const spaceMax = (viewMinCss - 40) / MIN_VIEW_ZOOM;
  const screenN = TARGET_DENSITY * spaceMax * spaceMax;
  const [lo, hi] = RANGE[engine];
  const population = Math.round(clamp(Math.min(perfN, screenN), lo, hi) / 1000) * 1000;
  return { population, spaceSize: spaceFor(population) };
}

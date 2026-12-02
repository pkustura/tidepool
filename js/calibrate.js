// What this device can run: a cost model fitted from a short probe, the
// colony it should start with (auto-size), and how far Population, Space and
// Reach may go together (caps).
//
// main.js times a throwaway colony on the active engine at two reaches (the
// probe); this module turns the two timings into a cost per particle and a
// cost per candidate (a particle the 3x3 cell scan has to look at), which
// predict the step time of any population, space and reach. Pure: no DOM, no
// engine. See docs/superpowers/specs/2026-12-01-device-caps-design.md.
import { CPU_MAX_POP, GPU_MAX_POP, SPACE_MAX, clamp, cellSizeFor } from './sim.js';

export const TARGET_DENSITY = 0.003125;  // particles per square unit (50,000 in 4,000²)
export const BUDGET_MS = 6;              // auto-size: per step, leaving room to draw at 60 fps
export const CAP_BUDGET_MS = 15;         // caps: per settled step, the most a user can ask for by hand
export const CLUMPING = 1.5;             // a settled colony over a fresh one (median 1.38, p90 2.4)
export const SAFETY = 0.8;               // headroom for timing noise and throttling
export const MIN_VIEW_ZOOM = 0.08;       // keep structures legible in the first view
// The two reaches can't come from the sliders or a link (steps of 5, whole
// numbers), so main.js can tell its own probe's reach from the user's.
export const PROBE = {
  cpu:    { n: 20000,  steps: 8,  reach: [15.5, 60.5] },
  webgpu: { n: 100000, steps: 20, reach: [15.5, 60.5] }
};
export const RANGE = {
  cpu:    [10000, 50000],
  webgpu: [20000, GPU_MAX_POP]
};
export const MAX_POP = { cpu: CPU_MAX_POP, webgpu: GPU_MAX_POP };
export const FALLBACK = { population: 50000, spaceSize: 4000 };
// The sliders' own ranges and steps, which the caps narrow.
export const SLIDER = {
  population: { min: 200, step: 100 },
  spaceSize:  { min: 600, max: SPACE_MAX, step: 200 },
  reach:      { min: 15, max: 150, step: 5 }
};
const DEFAULT_REACH = 35;

// ms, for an engine that couldn't be measured: about four times slower than
// the machine in the design doc, so its caps are cautious.
export const DEFAULT_COST = {
  cpu:    { perParticle: 2.5e-4, perCandidate: 1e-5 },
  webgpu: { perParticle: 5e-6,   perCandidate: 1e-7 }
};

const spaceFor = (n) => clamp(Math.round(Math.sqrt(n / TARGET_DENSITY) / 200) * 200, SLIDER.spaceSize.min, SLIDER.spaceSize.max);

// The space that holds this engine's probe colony at the target density.
export function probeSpace(engine){
  return spaceFor(PROBE[engine].n);
}

// --- cost model ---

// Mean number of particles in the 3x3 cells around a particle of a freshly
// seeded colony. Seeding fills the middle 80% of the tank; per axis, a scan
// window of w overlaps that square by w(1 - w/4L) on average, because windows
// near the edge hang over it.
export function candidates(population, spaceSize, reach){
  const L = 0.8 * spaceSize;
  const w = 3 * cellSizeFor(spaceSize, reach);
  const share = w < 2 * L ? (w / L) * (1 - w / (4 * L)) : 1;
  return population * share * share;
}

export function predictMs(cost, { population, spaceSize, reach }){
  return population * (cost.perParticle + cost.perCandidate * candidates(population, spaceSize, reach));
}

export function usableCost(c){
  return !!c && Number.isFinite(c.perParticle) && c.perParticle >= 0
    && Number.isFinite(c.perCandidate) && c.perCandidate > 0;
}

// Two timings of the probe colony, at different reaches, to a cost. Returns
// null when a timing is unusable; callers fall back.
export function solveCost(engine, probes){
  if (!probes.every((p) => Number.isFinite(p.msPerStep) && p.msPerStep > 0)) return null;
  const { n } = PROBE[engine];
  const [lo, hi] = probes.map((p) => ({ ms: p.msPerStep / n, cand: candidates(n, probeSpace(engine), p.reach) }));
  let perCandidate = (hi.ms - lo.ms) / (hi.cand - lo.cand);
  let perParticle = lo.ms - perCandidate * lo.cand;
  // Noise can hide one of the two terms. Take the cautious reading: charge
  // the other one with the whole timing.
  if (perCandidate <= 0){ perParticle = lo.ms; perCandidate = hi.ms / hi.cand; }
  else if (perParticle < 0){ perParticle = 0; perCandidate = Math.max(lo.ms / lo.cand, hi.ms / hi.cand); }
  return { perParticle, perCandidate };
}

// The cached costs: { cpu?, webgpu? }, with anything unusable dropped so that
// engine is simply measured again.
export function readCosts(json){
  const out = {};
  let raw = null;
  try { raw = JSON.parse(json); } catch {}
  if (raw && typeof raw === 'object')
    for (const name of Object.keys(PROBE)) if (usableCost(raw[name])) out[name] = raw[name];
  return out;
}

// --- auto-size ---

// Largest colony at the target density that fits the step budget at this
// reach, capped so the first view (fitted to the shorter canvas side) doesn't
// zoom out past MIN_VIEW_ZOOM. Returns null without a usable cost.
export function chooseSize({ engine, cost, reach, viewMinCss }){
  if (!usableCost(cost)) return null;
  const [lo, hi] = RANGE[engine];
  const spaceMax = (viewMinCss - 40) / MIN_VIEW_ZOOM;
  const screenN = TARGET_DENSITY * spaceMax * spaceMax;
  const sized = (n) => ({ population: n, spaceSize: clamp(Math.sqrt(n / TARGET_DENSITY), SLIDER.spaceSize.min, SLIDER.spaceSize.max), reach });
  const perfN = 1000 * lastFit(lo / 1000, hi / 1000, (k) => predictMs(cost, sized(k * 1000)) <= BUDGET_MS * SAFETY);
  const population = Math.round(clamp(Math.min(perfN, screenN), lo, hi) / 1000) * 1000;
  return { population, spaceSize: spaceFor(population) };
}

// --- caps ---

// Largest integer in [lo, hi] that passes, for a test that only goes from
// true to false. lo is returned even if it fails.
function lastFit(lo, hi, passes){
  while (lo < hi){
    const mid = Math.ceil((lo + hi) / 2);
    if (passes(mid)) lo = mid; else hi = mid - 1;
  }
  return lo;
}

// What one step may cost on a freshly seeded colony. Never below the smallest
// auto-sized colony, so the starting colony is always allowed.
export function capBudget(engine, cost){
  const population = RANGE[engine][0];
  return Math.max(CAP_BUDGET_MS * SAFETY / CLUMPING, predictMs(cost, { population, spaceSize: spaceFor(population), reach: DEFAULT_REACH }));
}

// How far each slider may go while the other two stay where they are. All
// three share one budget, so moving one towards more work leaves less room
// for the others.
export function capsFor(engine, cost, dims){
  const budget = capBudget(engine, cost);
  const fits = (change) => predictMs(cost, { ...dims, ...change }) <= budget;
  const { population: P, spaceSize: S, reach: R } = SLIDER;
  const populationMax = P.step * lastFit(P.min / P.step, MAX_POP[engine] / P.step, (k) => fits({ population: k * P.step }));
  const reachMax = R.step * lastFit(R.min / R.step, R.max / R.step, (k) => fits({ reach: k * R.step }));
  // Downward from here, not a search: above 10,240 the cell size steps with
  // space (cellSizeFor), so the cost isn't perfectly monotonic.
  let spaceMin = fits({}) ? dims.spaceSize : S.max;
  while (spaceMin - S.step >= S.min && fits({ spaceSize: spaceMin - S.step })) spaceMin -= S.step;
  return { populationMax, reachMax, spaceMin };
}

// Settings from elsewhere (history, a link, another engine) brought within
// this device's caps. Density and reach give a colony its character, so they
// are kept: the colony gets smaller, with fewer particles in a smaller tank.
export function fitToCaps(engine, cost, { population, spaceSize, reach }){
  const budget = capBudget(engine, cost);
  const max = MAX_POP[engine];
  const fits = (d) => predictMs(cost, d) <= budget;
  if (population <= max && fits({ population, spaceSize, reach })) return { population, spaceSize, reach };
  const { population: P, spaceSize: S, reach: R } = SLIDER;
  const density = population / (spaceSize * spaceSize);
  for (let s = Math.floor(spaceSize / S.step) * S.step; s >= S.min; s -= S.step){
    const n = Math.max(P.min, Math.min(population, Math.round(density * s * s / P.step) * P.step));
    const d = { population: n, spaceSize: s, reach };
    if (n <= max && fits(d)) return d;
  }
  // Still too crowded in the smallest tank: thin it out, then shorten reach.
  const d = { population: Math.min(population, capsFor(engine, cost, { population: P.min, spaceSize: S.min, reach }).populationMax), spaceSize: S.min, reach };
  while (!fits(d) && d.reach > R.min) d.reach = Math.max(R.min, d.reach - R.step);
  return d;
}

// Space and reach brought within the caps for a population that must not
// change (changing it reseeds). Reach is rescaled into what's allowed rather
// than cut off, so random rolls spread over the range.
export function fitDynamics(engine, cost, { population, spaceSize, reach }){
  const { spaceSize: S, reach: R } = SLIDER;
  const budget = capBudget(engine, cost);
  while (spaceSize < S.max && predictMs(cost, { population, spaceSize, reach: R.min }) > budget) spaceSize += S.step;
  const { reachMax } = capsFor(engine, cost, { population, spaceSize, reach: R.min });
  const t = (reach - R.min) / (R.max - R.min);
  return { population, spaceSize, reach: R.min + Math.round(t * (reachMax - R.min) / R.step) * R.step };
}

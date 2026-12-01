import { state, rules, CPU_MAX_POP, GPU_MAX_POP, RULE_MODES, world, pointer, gridDims, seedColony, scatterColony, makeRules, initMass, initWeights, clamp } from './sim.js';
import { encodeRecipe, decodeRecipe } from './share.js';
import { createHistory } from './history.js';
import { camera, view, fitCamera } from './camera.js';
import { createCpuEngine } from './cpu-engine.js';
import { createGpuEngine } from './gpu-engine.js';
import { attachInput } from './input.js';
import { buildUI } from './ui.js';
import { chooseSize, probeSpace, PROBE, FALLBACK } from './calibrate.js';

const canvas = document.getElementById('pool');
const layer = document.getElementById('canvasLayer');
const gpuCanvas = document.getElementById('poolGpu');
let engine = createCpuEngine(canvas);
let gpuEngine = null;
let gpuCreating = null;   // in-flight creation, shared by overlapping setEngine calls
const cpuEngine = engine;

// Switch the active engine. Resolves false (keeping the current engine) when
// the requested one is unavailable.
let switchSeq = 0, switchWanted = '';
async function setEngine(name){
  const seq = ++switchSeq;   // a later call supersedes this one while it awaits
  switchWanted = name;
  if (name === engine.name) return true;
  let next;
  if (name === 'cpu') next = cpuEngine;
  else if (name === 'webgpu'){
    if (!gpuEngine){
      if (!gpuCreating) gpuCreating = createGpuEngine(gpuCanvas, onGpuLost);
      const r = await gpuCreating;
      if (!r.ok){
        gpuCreating = null;
        ui.setEngineAvailability(false, 'WebGPU unavailable' + (r.reason ? ' (' + r.reason + ')' : ''));
        return false;
      }
      if (!gpuEngine) gpuEngine = r.engine;
      if (seq !== switchSeq) return switchWanted === name;   // superseded; engine stays created
    }
    next = gpuEngine;
  } else return false;
  if (name === 'cpu') state.population = Math.min(state.population, CPU_MAX_POP);
  engine = next;
  canvas.hidden = name !== 'cpu';
  gpuCanvas.hidden = name !== 'webgpu';
  engine.setGrid();   // dynamics may have changed while it was inactive
  engine.resize();
  ui.setEngine(name);
  loadColony(seedColony(state.population));
  return true;
}

// Unexpected device loss: forget the dead engine and carry on with the CPU one.
function onGpuLost(){
  gpuEngine = null;
  gpuCreating = null;
  if (engine.name === 'webgpu') setEngine('cpu');
  ui.setEngineAvailability(false, 'WebGPU lost, using CPU');
}

function resize(){
  const r = layer.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return;
  view.w = r.width; view.h = r.height;
  engine.resize();
}
// Watch the canvas layer box itself rather than the window. Mobile Chrome can
// lay the page out at a transitional size (e.g. opening from another
// app) and never fire a window resize once it settles, leaving the pixel
// buffer a different shape from its box and stretching every particle.
// The observer fires whenever the box's real size changes, window
// resizes included.
new ResizeObserver(resize).observe(layer);

// Theme: dark by default, chosen from the panel, remembered per browser.
// 'system' removes the attribute so the stylesheet follows the OS setting.
const THEME_KEY = 'tidepool-theme';
try {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === 'dark' || saved === 'light' || saved === 'system') state.theme = saved;
} catch {}
function applyTheme(theme){
  if (theme === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', theme);
  try { localStorage.setItem(THEME_KEY, theme); } catch {}
  readBg();
}

// Background color for the trail wash, read from CSS on startup, on a theme
// change, and when the OS color scheme flips (the stylesheet swaps --bg).
let bgRgb = [0xED, 0xF1, 0xEA];
function readBg(){
  const css = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  const v = parseInt((css.length === 7 ? css : '#edf1ea').replace('#',''), 16);
  bgRgb = [(v>>16)&255, (v>>8)&255, v&255];
}
applyTheme(state.theme);
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', readBg);

// Live particle count, for the readout.
let colonyN = 0;
let loadSeq = 0;   // bumped by every load, so a pending scatter can tell it is stale
function loadColony(colony){
  loadSeq++;
  engine.load(colony);
  colonyN = colony.n;
}

// Space or reach changed: resize the world, the engine's grid and the camera.
function applyDynamics(){
  world.w = state.spaceSize;
  world.h = state.spaceSize;
  engine.setGrid();
  fitCamera();
}

// --- auto-size (js/calibrate.js) ---
// Time a throwaway colony on the active engine, then size the real one to
// the device. The measurement, not the chosen size, is cached per engine, so
// the screen cap is recomputed for whatever viewport the page loads in.
const AUTOSIZE_KEY = 'tidepool-autosize-v1';
let calibrating = false;      // the loop skips drawing the throwaway colony
let autoSizeSource = null;    // 'probe' | 'cache' | 'fallback'
function readAutoSizeCache(){
  try { return JSON.parse(localStorage.getItem(AUTOSIZE_KEY)) || {}; } catch { return {}; }
}
function writeAutoSizeCache(name, measurement){
  try {
    const cache = readAutoSizeCache();
    cache[name] = measurement;
    localStorage.setItem(AUTOSIZE_KEY, JSON.stringify(cache));
  } catch {}
}
// While `calibrating`, the loop neither steps nor draws, so the timing is the
// probe's own and the user's Pause setting is never touched.
async function probe(name){
  const eng = engine;
  // A device loss or engine switch mid-probe would time the wrong engine.
  const stillOurs = () => { if (engine !== eng) throw new Error('engine changed during probe'); };
  const { n, steps } = PROBE[name];
  calibrating = true;
  try {
    world.w = world.h = probeSpace(name);
    eng.setGrid();
    loadColony(seedColony(n));
    for (let i=0;i<3;i++) eng.step();
    await eng.flush();
    stillOurs();
    const t0 = performance.now();
    for (let i=0;i<steps;i++) eng.step();
    await eng.flush();
    stillOurs();
    return { probeN: n, msPerStep: (performance.now() - t0) / steps };
  } finally {
    calibrating = false;
  }
}
// Single-flight: a second call (e.g. a double-clicked Fit button) joins the
// run already in progress instead of starting an overlapping probe.
let autoSizing = null;
function autoSize(opts){
  if (!autoSizing) autoSizing = runAutoSize(opts).finally(() => { autoSizing = null; });
  return autoSizing;
}
async function runAutoSize({ force = false } = {}){
  const name = engine.name;
  let source = 'cache';
  let measurement = force ? null : readAutoSizeCache()[name];
  if (!measurement){
    try {
      measurement = await probe(name);
      writeAutoSizeCache(name, measurement);
      source = 'probe';
    } catch { measurement = null; }
  }
  // If the engine changed meanwhile (device lost, user switched), the size
  // was meant for another engine: fall back rather than overload this one.
  if (engine.name !== name) measurement = null;
  let size = measurement && chooseSize({
    engine: name, probeN: measurement.probeN, msPerStep: measurement.msPerStep,
    viewMinCss: Math.min(view.w, view.h)
  });
  if (!size){ size = FALLBACK; source = 'fallback'; }
  state.population = size.population;
  state.spaceSize = size.spaceSize;
  applyDynamics();
  loadColony(seedColony(state.population));
  ui.refreshDynamics();
  autoSizeSource = source;
}

// --- colony history (js/history.js) ---
// A recipe is everything that defines a colony, minus viewing preferences
// (speed, trail, theme, stir, engine). Going back reseeds from it: same
// rules, fresh positions.
const history = createHistory();
let maxSpecimen = 0;   // specimen numbers stay unique across the session
function captureRecipe(){
  return {
    specimenNo: state.specimenNo, ruleMode: state.ruleMode, groupCount: state.groupCount,
    near: Float32Array.from(rules.near), far: Float32Array.from(rules.far),
    ...withOriginals(rules),
    mass: Float32Array.from(rules.mass), weight: Float32Array.from(rules.weight),
    population: state.population, spaceSize: state.spaceSize,
    reach: state.reach, momentum: state.momentum
  };
}
// The affinities a colony started with, kept with its entry (in memory only,
// not in share links) so edits can be undone.
function withOriginals({ near, far }){
  return { origNear: Float32Array.from(near), origFar: Float32Array.from(far) };
}
// The parts of a colony the user can change after creating it (affinities,
// and the Species and Dynamics sliders). Its regime and group count are never
// re-captured: the Group and Regime controls write the *next* colony's values
// into state before asking for it. `rules` still holds the current colony's
// arrays at that point, so capturing those is safe.
function withLatestTweaks(entry){
  return {
    ...entry,
    near: Float32Array.from(rules.near), far: Float32Array.from(rules.far),
    mass: Float32Array.from(rules.mass), weight: Float32Array.from(rules.weight),
    population: state.population, spaceSize: state.spaceSize,
    reach: state.reach, momentum: state.momentum
  };
}
function showSpecimen(){
  document.getElementById('specimenNo').textContent = String(state.specimenNo).padStart(4,'0');
}
function historyLabel(r){
  const groups = r.groupCount === 1 ? '1 group' : `${r.groupCount} groups`;
  return `No. ${String(r.specimenNo).padStart(4,'0')} · ${groups} · ${(RULE_MODES[r.ruleMode] || {}).label || r.ruleMode}`;
}
// Labels must be unique (the dropdown is keyed by them): the same colony can
// appear twice, e.g. a link opened twice, so repeats get " (2)", " (3)"...
function refreshHistoryUI(){
  const seen = new Map();
  const labels = history.entries().map((r) => {
    const base = historyLabel(r);
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base} (${n})`;
  });
  ui.setHistory({ labels, current: history.currentIndex() });
}
function applyRecipe(r){
  state.specimenNo = r.specimenNo;
  maxSpecimen = Math.max(maxSpecimen, r.specimenNo);
  state.ruleMode = r.ruleMode;
  state.groupCount = r.groupCount;
  rules.near = Float32Array.from(r.near);
  rules.far = Float32Array.from(r.far);
  rules.mass = Float32Array.from(r.mass);
  rules.weight = Float32Array.from(r.weight);
  state.population = r.population;
  if (engine.name === 'cpu') state.population = Math.min(state.population, CPU_MAX_POP);
  state.spaceSize = r.spaceSize;
  state.reach = r.reach;
  state.momentum = r.momentum;
  applyDynamics();
  loadColony(seedColony(state.population));
  state.generation = 0;
  showSpecimen();
  ui.refreshMatrix();
  ui.refreshPhysiology();   // rebuilds the Mass/Ratio sliders from the restored rules
  ui.refreshRecipe();
  refreshHistoryUI();
}
// Leave the current colony (saving its latest settings) for another entry.
function goToEntry(index){
  const current = history.currentIndex();
  if (index < 0 || index >= history.entries().length || index === current){ refreshHistoryUI(); return; }
  history.update(current, withLatestTweaks(history.entries()[current]));
  applyRecipe(history.select(index));
}

// --- affinity edits ---
// Both engines read rules.near/far on every step, so edits need no reseed.
function currentEntry(){ return history.entries()[history.currentIndex()]; }
function affinitiesEdited(){
  const e = currentEntry();
  const differs = (a, b) => a.length !== b.length || a.some((v, i) => v !== b[i]);
  return !!e && (differs(rules.near, e.origNear) || differs(rules.far, e.origFar));
}
function resetAffinities(){
  const e = currentEntry();
  if (!e) return;
  rules.near = Float32Array.from(e.origNear);
  rules.far = Float32Array.from(e.origFar);
  ui.refreshMatrix();
}

// --- share links (js/share.js) ---
// Opening a link keeps this device's (auto-sized) population and sizes the
// tank so the density matches the sharer's colony: rules come from the link,
// load comes from this device.
function loadSharedFromHash({ atStartup = false } = {}){
  const m = location.hash.match(/^#c=([A-Za-z0-9_-]+)$/);
  const shared = m && decodeRecipe(m[1]);
  if (!shared) return false;
  const density = shared.population / (shared.spaceSize * shared.spaceSize);
  const maxPop = engine.name === 'cpu' ? CPU_MAX_POP : GPU_MAX_POP;
  const target = Math.min(state.population, maxPop);
  const spaceSize = clamp(Math.round(Math.sqrt(target / density) / 200) * 200, 600, 20000);
  // Then fit the population to the rounded tank: rounding a small tank to
  // 200 units alone moves the density by up to ~8%.
  const population = clamp(Math.round(density * spaceSize * spaceSize / 100) * 100, 200, maxPop);
  // The link's own affinities are what Reset goes back to.
  const recipe = { ...shared, ...withOriginals(shared), population, spaceSize };
  const current = history.currentIndex();
  if (atStartup && history.entries().length === 1){
    history.update(0, recipe);          // replaces the random first colony
    history.select(0);
  } else {
    if (current >= 0) history.update(current, withLatestTweaks(history.entries()[current]));
    history.record(recipe);             // a link pasted into an open tab
  }
  applyRecipe(recipe);   // population already fitted to this device above
  // Clear the link from the address bar once loaded: otherwise copying the
  // address later shares this colony rather than the one on screen, and
  // pasting the same link again wouldn't fire hashchange. (window.history:
  // the local `history` is the colony list.)
  window.history.replaceState(null, '', location.pathname + location.search);
  return true;
}
// Share the current colony (identity plus its latest tweaks). Phones get the
// system share sheet; elsewhere the link is copied.
async function shareColony(){
  const entry = currentEntry();
  const url = location.origin + location.pathname + '#c=' + encodeRecipe(withLatestTweaks(entry));
  if (navigator.share){
    try { await navigator.share({ title: 'Tidepool', url }); } catch {}   // cancelled is fine
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    ui.flashShare('Copied');
  } catch {
    window.prompt('Copy this link', url);   // no clipboard access
  }
}

function newColony(){
  const leaving = history.currentIndex();
  if (leaving >= 0) history.update(leaving, withLatestTweaks(history.entries()[leaving]));
  state.specimenNo = ++maxSpecimen;
  showSpecimen();
  makeRules(state.groupCount);
  initMass(state.groupCount);
  initWeights(state.groupCount);
  loadColony(seedColony(state.population));
  state.generation = 0;
  history.record(captureRecipe());
  ui.refreshMatrix();       // after record: Reset compares with this entry
  ui.refreshPhysiology();
  refreshHistoryUI();
}

// The read is async: drop the result if another colony was loaded or the
// engine changed meanwhile, or it would overwrite the newer state.
function scatter(){
  const seq = loadSeq, eng = engine;
  return eng.readParticles().then((colony) => {
    if (seq !== loadSeq || eng !== engine) return;
    scatterColony(colony);
    loadColony(colony);
  }).catch(() => {});   // e.g. device lost mid-read; the fallback handles it
}

const input = attachInput(layer);
const ui = buildUI({
  async onEngine(name){
    // A failed switch leaves the active engine in place; make the panel say so.
    if (!(await setEngine(name))) ui.setEngine(engine.name);
  },
  onNewColony: newColony,
  onScatter: scatter,
  onPopulation(){ loadColony(seedColony(state.population)); },
  onRatio(){ loadColony(seedColony(state.population)); },
  // fit=false (reach only): regrid without touching world or camera.
  onDynamics(fit = true){ if (fit) applyDynamics(); else engine.setGrid(); },
  onPhysioRandomize(){
    initMass(state.groupCount);
    initWeights(state.groupCount);
    loadColony(seedColony(state.population));
  },
  onTheme: applyTheme,
  onFitToDevice: () => autoSize({ force: true }),
  onStir: () => input.refreshCursor(),
  onHistorySelect: goToEntry,
  onHistoryStep: (delta) => goToEntry(history.currentIndex() + delta),
  onShare: shareColony,
  affinitiesEdited, onResetAffinities: resetAffinities
});

let stepAcc = 0;
let frameSum = 0, frameCount = 0, lastT = 0, statT = 0;
function loop(t){
  // Mean rAF interval over each 500 ms window, for the readout.
  if (lastT){ frameSum += t - lastT; frameCount++; }
  lastT = t;
  if (t - statT >= 500){
    if (frameCount){
      const ms = frameSum / frameCount;
      ui.setReadout({ frameMs: ms, fps: 1000 / ms });
    }
    frameSum = frameCount = 0; statT = t;
  }
  if (!state.paused && !calibrating){
    // fixed-step physics decoupled from render rate: timeScale > 1 runs
    // multiple steps per frame, timeScale < 1 skips frames, so the same
    // dynamics can be examined slower or faster without changing them
    stepAcc += state.timeScale;
    while (stepAcc >= 1){
      engine.step();
      state.generation++;
      stepAcc -= 1;
    }
  }
  if (!calibrating) engine.draw({ trailAlpha: state.trailAlpha, bg: bgRgb });
  if (state.generation % 6 === 0){
    ui.setReadout({ population: colonyN, generation: state.generation });
  }
  requestAnimationFrame(loop);
}

// --- init ---
resize();
engine.setGrid();
fitCamera();
newColony();
// Test hook; the API is listed in the plan and kept stable.
window.__sim = {
  state, rules, camera, pointer, newColony, applyDynamics,
  setEngine, gridDims, scatter,
  loseGpu(){ if (gpuEngine) gpuEngine.device.destroy(); },
  get engine(){ return engine; },
  stepN(n){ for (let i=0;i<n;i++) engine.step(); },
  particles(){ return engine.readParticles(); },
  grid(){ return engine.grid(); },  // WebGPU only
  autoSize, affinitiesEdited, resetAffinities,
  goTo: goToEntry, share: shareColony,
  reseed(){ loadColony(seedColony(state.population)); },
  history: { entries: () => history.entries(), currentIndex: () => history.currentIndex() },
  get autoSizeSource(){ return autoSizeSource; }
};
requestAnimationFrame(loop);
// WebGPU by default, switched to once the loop is already running on CPU; a
// failed or slow attempt leaves the CPU engine running. Then size the colony
// to the device. `ready` settles when both are done, success or not; tests
// wait on it so a late resize can't overwrite their own setup.
window.__sim.ready = setEngine('webgpu').catch(() => {}).then(() => autoSize()).catch(() => {})
  .then(() => { loadSharedFromHash({ atStartup: true }); }).catch(() => {});
// A link pasted into an already-open tab only changes the hash (no reload).
window.addEventListener('hashchange', () => {
  window.__sim.ready.then(() => loadSharedFromHash());
});

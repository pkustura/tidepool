import { state, rules, CPU_MAX_POP, world, pointer, gridDims, seedColony, scatterColony, makeRules, initMass, initWeights } from './sim.js';
import { camera, view, fitCamera } from './camera.js';
import { createCpuEngine } from './cpu-engine.js';
import { createGpuEngine } from './gpu-engine.js';
import { attachInput } from './input.js';
import { buildUI } from './ui.js';

const canvas = document.getElementById('pool');
const layer = document.getElementById('canvasLayer');
const gpuCanvas = document.getElementById('poolGpu');
let engine = createCpuEngine(canvas);
let gpuEngine = null;
let gpuCreating = null;   // in-flight creation, shared by overlapping setEngine calls
const cpuEngine = engine;

// Switch the active engine. Resolves false (keeping the current engine) when
// the requested one is unavailable.
async function setEngine(name){
  if (name === engine.name) return true;
  let next;
  if (name === 'cpu') next = cpuEngine;
  else if (name === 'webgpu'){
    if (!gpuEngine){
      if (!gpuCreating) gpuCreating = createGpuEngine(gpuCanvas, onGpuLost);
      const r = await gpuCreating;
      if (!r.ok){ gpuCreating = null; ui.setEngineAvailability(false, 'WebGPU unavailable'); return false; }
      if (!gpuEngine) gpuEngine = r.engine;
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

// Background color for the trail wash, read from CSS once and again when
// the OS color scheme flips (the stylesheet swaps --bg on that query).
let bgRgb = [0xED, 0xF1, 0xEA];
function readBg(){
  const css = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  const v = parseInt((css.length === 7 ? css : '#edf1ea').replace('#',''), 16);
  bgRgb = [(v>>16)&255, (v>>8)&255, v&255];
}
readBg();
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', readBg);

// Live particle count, for the readout.
let colonyN = 0;
function loadColony(colony){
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

function newColony(){
  state.specimenNo++;
  document.getElementById('specimenNo').textContent = String(state.specimenNo).padStart(4,'0');
  makeRules(state.groupCount);
  initMass(state.groupCount);
  initWeights(state.groupCount);
  loadColony(seedColony(state.population));
  state.generation = 0;
  ui.refreshMatrix();
  ui.refreshPhysiology();
}

function scatter(){
  engine.readParticles().then((colony) => {
    scatterColony(colony);
    loadColony(colony);
  });
}

attachInput(layer);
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
  }
});

let stepAcc = 0;
window.__prof = { step: 0, draw: 0, frames: 0 };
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
  if (!state.paused){
    // fixed-step physics decoupled from render rate: timeScale > 1 runs
    // multiple steps per frame, timeScale < 1 skips frames, so the same
    // dynamics can be examined slower or faster without changing them
    stepAcc += state.timeScale;
    const t0 = performance.now();
    while (stepAcc >= 1){
      engine.step();
      state.generation++;
      stepAcc -= 1;
    }
    window.__prof.step += performance.now() - t0;
  }
  const t1 = performance.now();
  engine.draw({ trailAlpha: state.trailAlpha, bg: bgRgb });
  window.__prof.draw += performance.now() - t1;
  window.__prof.frames++;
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
// WebGPU by default; a failed attempt leaves the CPU engine running.
await setEngine('webgpu');

// Test hook; the API is listed in the plan and kept stable.
window.__sim = {
  state, rules, camera, pointer, newColony, applyDynamics,
  setEngine, gridDims,
  loseGpu(){ if (gpuEngine) gpuEngine.device.destroy(); },
  get engine(){ return engine; },
  stepN(n){ for (let i=0;i<n;i++) engine.step(); },
  particles(){ return engine.readParticles(); },
  grid(){ return engine.grid(); }   // WebGPU only
};
requestAnimationFrame(loop);

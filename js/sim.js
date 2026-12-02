// Simulation settings, rules and seeding. No DOM and no engine code, so
// both engines and the UI share one source of truth.

export const PALETTE = [
  { name:'cyan',    hex:'#4FD9E8' },
  { name:'magenta', hex:'#E85FB0' },
  { name:'lime',    hex:'#B7DE3E' },
  { name:'amber',   hex:'#F2A93C' },
  { name:'violet',  hex:'#9B84E8' },
  { name:'rose',    hex:'#EE7F7F' },
  { name:'blue',    hex:'#4C7DF0' },
  { name:'jade',    hex:'#3DC98A' }
];
// One color per group, so the palette sets the limit. The Groups slider,
// share-link validation and the render shader's palette all follow it.
export const MAX_GROUPS = PALETTE.length;

export const COLLISION_R = 8;
// Stir area radius in CSS pixels on screen; world size follows the zoom
// (camera.js stirRadius), so it covers the same share of the view at any
// zoom or tank size.
export const STIR_RADIUS_PX = 90;
export const WALL_MARGIN = 28;
export const WALL_FORCE = 0.35;
export const WALL_DAMP = 0.35;
export const FORCE_SCALE = 0.62;
// 0.008 lets a phone fit even the largest (SPACE_MAX) tank on screen.
export const MIN_ZOOM = 0.008, MAX_ZOOM = 4;

export const CPU_MAX_POP = 50000;
// Below this the device's measured caps decide. 4M is what WebGPU's default
// limits guarantee: 62,500 workgroups of 64 per dispatch (limit 65,535) and
// 96 MB particle buffers (binding limit 128 MiB).
export const GPU_MAX_POP = 4000000;
// The largest tank: holds about 5M particles at the target density, so big
// colonies keep normal density. Share links store it in 16 bits.
export const SPACE_MAX = 40000;

export const state = {
  groupCount: 5,
  engine: 'cpu',   // active engine name; ui.setEngine keeps it in step
  population: 50000,
  // Stir: off by default, so a drag pans; on, a drag stirs (Shift flips it
  // for one drag on desktop). Strength scales the tangential push.
  stirEnabled: false,
  stirStrength: 4,
  theme: 'dark',    // 'dark' | 'light' | 'system'; applied by main.js
  momentum: 0.75,
  reach: 35,
  paused: false,
  specimenNo: 0,
  generation: 0,
  ruleMode: 'random',
  // Large by default: cost per step grows with how crowded the tank is, so
  // a roomy tank keeps cranking the population from turning into a crawl.
  spaceSize: 4000,
  timeScale: 1,
  trailAlpha: 0.7
};

// World space is the fixed simulation domain (walls, seeding, spatial grid
// all live here). Reassign w/h when state.spaceSize changes.
export const world = { w: state.spaceSize, h: state.spaceSize };

// Stir pointer, in world coordinates.
export const pointer = { active:false, x:0, y:0 };

// Per-colony rules. One object whose fields are reassigned on a new colony
// (near/far are groupCount*groupCount Float32Arrays; mass/weight are
// per-group), so importers always see the current ones.
export const rules = {
  near: new Float32Array(0),
  far: new Float32Array(0),
  mass: new Float32Array(0),
  weight: new Float32Array(0)
};

export function clamp(v, lo, hi){ return Math.min(hi, Math.max(lo, v)); }

export function rnd(a,b){ return a + Math.random()*(b-a); }

// Cell size is at least 20 so the grid stays under 300 x 300 cells. Cells
// normally match reach. Very large tanks grow them so the GPU grid stays
// within 512 x 512 cells (its prefix sum's limit); a cell bigger than reach
// is still correct, the 3x3 scan just checks more candidates.
export function cellSizeFor(space, reach){
  return Math.max(20, reach, Math.ceil(space / 512));
}
export function gridDims(){
  const cellSize = cellSizeFor(Math.max(world.w, world.h), state.reach);
  return {
    cellSize,
    cols: Math.max(1, Math.ceil(world.w/cellSize)),
    rows: Math.max(1, Math.ceil(world.h/cellSize))
  };
}

const NEAR_SELF_RANGE = [-0.3, 0.6];
const FAR_SELF_RANGE = [-0.4, 0.4];

function makeUniformSet(count, selfRange){
  const m = new Float32Array(count*count);
  for (let i=0;i<count;i++){
    for (let j=0;j<count;j++){
      m[i*count+j] = i===j ? rnd(selfRange[0], selfRange[1]) : rnd(-1, 1);
    }
  }
  return m;
}

// Each regime is a distinct hypothesis about what makes group affinities
// produce compelling self-organization. Near = short-range bonding/adhesion,
// Far = a longer, weaker field (electrostatic/chemotactic-style pull).
export const RULE_MODES = {
  random: {
    label: 'Random',
    gen(count){
      return {
        near: makeUniformSet(count, NEAR_SELF_RANGE),
        far: makeUniformSet(count, FAR_SELF_RANGE)
      };
    }
  },
  bonded: {
    label: 'Bonded',
    // Near/far are anti-correlated in sign for most pairs, so a pair mostly
    // settles at a preferred separation (attract close + repel far, or the
    // reverse) instead of both bands pulling the same way. This is the
    // mechanism behind stable shells/orbits rather than blobs or gas.
    gen(count){
      const ANTI_CORR = 0.75;
      const near = new Float32Array(count*count);
      const far = new Float32Array(count*count);
      for (let i=0;i<count;i++){
        for (let j=0;j<count;j++){
          const idx = i*count+j;
          const isSelf = i===j;
          const nearVal = isSelf ? rnd(NEAR_SELF_RANGE[0], NEAR_SELF_RANGE[1]) : rnd(-1, 1);
          const farRange = isSelf ? FAR_SELF_RANGE : [-1, 1];
          const farMag = Math.abs(rnd(farRange[0], farRange[1]));
          let farSign = nearVal >= 0 ? -1 : 1;
          if (Math.random() > ANTI_CORR) farSign = Math.random() < 0.5 ? 1 : -1;
          near[idx] = nearVal;
          far[idx] = farMag * farSign;
        }
      }
      return { near, far };
    }
  }
};
export const RULE_MODE_KEYS = Object.keys(RULE_MODES);

export function makeRules(count){
  const mode = RULE_MODES[state.ruleMode] || RULE_MODES[RULE_MODE_KEYS[0]];
  const pair = mode.gen(count);
  rules.near = pair.near;
  rules.far = pair.far;
}

// Mass scales how much a given force accelerates a group (a = F/m); it
// does not make the underlying near/far rules reciprocal, so a lopsided
// affinity between two groups still self-propels the pair as before —
// mass just changes how much each side of that pair moves in response.
export const MASS_MIN = 0.5, MASS_MAX = 2.2;
export function initMass(count){
  rules.mass = new Float32Array(count);
  for (let i=0;i<count;i++) rules.mass[i] = rnd(MASS_MIN, MASS_MAX);
}

// Relative population share per group — weights, not fractions (like
// parts in a recipe), so a 2:1 weight ratio holds regardless of how many
// groups exist. This is what lets a minority group end up consistently
// flanked by a majority partner, i.e. fixed-stoichiometry structure.
export const WEIGHT_MIN = 0.3, WEIGHT_MAX = 3;
export function initWeights(count){
  rules.weight = new Float32Array(count);
  for (let i=0;i<count;i++) rules.weight[i] = rnd(WEIGHT_MIN, WEIGHT_MAX);
}
function sampleGroup(){
  const weight = rules.weight;
  let total = 0;
  for (let i=0;i<weight.length;i++) total += weight[i];
  let r = Math.random()*total;
  for (let i2=0;i2<weight.length;i2++){
    r -= weight[i2];
    if (r <= 0) return i2;
  }
  return weight.length-1;
}

// An empty Colony of n particles (see js/engine.js for the shape).
export function makeColony(n){
  return {
    n,
    px: new Float32Array(n), py: new Float32Array(n),
    vx: new Float32Array(n), vy: new Float32Array(n),
    kind: new Uint8Array(n)
  };
}

// Colony: one engine-independent snapshot of particles. Per particle the
// Math.random order is x, y, then group; keep it, seeded tests depend on it.
export function seedColony(n){
  const colony = makeColony(n);
  for (let i=0;i<n;i++){
    colony.px[i] = rnd(world.w*0.1, world.w*0.9);
    colony.py[i] = rnd(world.h*0.1, world.h*0.9);
    colony.kind[i] = sampleGroup();
  }
  return colony;
}

// New positions and zero velocity; kinds are kept.
export function scatterColony(colony){
  for (let i=0;i<colony.n;i++){
    colony.px[i] = rnd(world.w*0.1, world.w*0.9);
    colony.py[i] = rnd(world.h*0.1, world.h*0.9);
    colony.vx[i] = 0; colony.vy[i] = 0;
  }
}

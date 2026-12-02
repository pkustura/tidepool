// WGSL source strings, exported by name.
import { MAX_GROUPS } from './sim.js';

// Params uniform, shared by every pass. 28 words = 112 bytes; the JS packing
// in gpu-engine.js (writeParams) must match this order.
export const PARAMS_WGSL = /* wgsl */`
struct Params {
  worldW: f32, worldH: f32, cellSize: f32, invCellSize: f32,
  cols: u32, rows: u32, n: u32, groupCount: u32,
  reach: f32, collisionR: f32, mid: f32, momentum: f32,
  forceScale: f32, wallMargin: f32, wallForce: f32, wallDamp: f32,
  stirX: f32, stirY: f32, stirRadius: f32, stirStrength: f32,
  stirActive: u32, numCells: u32, pad0: u32, pad1: u32,
  invCol: f32, invMidSpan: f32, invFarSpan: f32, pad2: f32,
}
struct Particle { pos: vec2<f32>, vel: vec2<f32>, kind: u32, pad: u32 }
`;

// Bin: cell index per particle (clamped, as in the CPU engine) and the
// particle's rank within its cell (atomicAdd returns the old count).
export const BIN_WGSL = PARAMS_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> src: array<Particle>;
@group(0) @binding(2) var<storage, read_write> cellCount: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> cellOf: array<u32>;
@group(0) @binding(4) var<storage, read_write> rank: array<u32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>){
  let i = gid.x;
  if (i >= P.n) { return; }
  let p = src[i].pos;
  let cx = u32(clamp(floor(p.x * P.invCellSize), 0.0, f32(P.cols - 1u)));
  let cy = u32(clamp(floor(p.y * P.invCellSize), 0.0, f32(P.rows - 1u)));
  let cell = cy * P.cols + cx;
  cellOf[i] = cell;
  rank[i] = atomicAdd(&cellCount[cell], 1u);
}
`;

// Shared by both scan levels: Blelloch exclusive scan of the 512-entry
// workgroup array `tmp` by 256 threads. Returns the total of all 512 entries.
// Must be called from uniform control flow (it contains barriers).
const SCAN512_WGSL = /* wgsl */`
var<workgroup> tmp: array<u32, 512>;

fn scan512(t: u32) -> u32 {
  var offset = 1u;
  for (var d = 256u; d > 0u; d = d >> 1u){
    workgroupBarrier();
    if (t < d){
      let ai = offset * (2u * t + 1u) - 1u;
      let bi = offset * (2u * t + 2u) - 1u;
      tmp[bi] = tmp[bi] + tmp[ai];
    }
    offset = offset << 1u;
  }
  workgroupBarrier();
  let total = tmp[511];
  if (t == 0u) { tmp[511] = 0u; }
  for (var d = 1u; d <= 256u; d = d << 1u){
    offset = offset >> 1u;
    workgroupBarrier();
    if (t < d){
      let ai = offset * (2u * t + 1u) - 1u;
      let bi = offset * (2u * t + 2u) - 1u;
      let v = tmp[ai];
      tmp[ai] = tmp[bi];
      tmp[bi] = tmp[bi] + v;
    }
  }
  workgroupBarrier();
  return total;
}
`;

// Scan level 1: each 256-thread workgroup scans 512 counts and writes the
// block total to blockSums.
export const SCAN_BLOCKS_WGSL = PARAMS_WGSL + SCAN512_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read_write> cellCount: array<atomic<u32>>;
@group(0) @binding(2) var<storage, read_write> cellStart: array<u32>;
@group(0) @binding(3) var<storage, read_write> blockSums: array<u32>;

@compute @workgroup_size(256)
fn main(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(workgroup_id) wid: vec3<u32>){
  let t = lid.x;
  let a = wid.x * 512u + 2u * t;
  let b = a + 1u;
  tmp[2u * t]      = select(0u, atomicLoad(&cellCount[a]), a < P.numCells);
  tmp[2u * t + 1u] = select(0u, atomicLoad(&cellCount[b]), b < P.numCells);
  let total = scan512(t);
  if (t == 0u) { blockSums[wid.x] = total; }
  if (a < P.numCells) { cellStart[a] = tmp[2u * t]; }
  if (b < P.numCells) { cellStart[b] = tmp[2u * t + 1u]; }
}
`;

// Scan level 2: one workgroup exclusive-scans the block totals in place
// (blockSums has 512 entries; 90,000 cells need 176; stale tail entries only
// affect unused outputs).
export const SCAN_TOTALS_WGSL = SCAN512_WGSL + /* wgsl */`
@group(0) @binding(0) var<storage, read_write> blockSums: array<u32>;

@compute @workgroup_size(256)
fn main(@builtin(local_invocation_id) lid: vec3<u32>){
  let t = lid.x;
  tmp[2u * t]      = blockSums[2u * t];
  tmp[2u * t + 1u] = blockSums[2u * t + 1u];
  scan512(t);
  blockSums[2u * t]      = tmp[2u * t];
  blockSums[2u * t + 1u] = tmp[2u * t + 1u];
}
`;

// Scan level 3: add each block's offset; the last entry of cellStart is n.
export const SCAN_ADD_WGSL = PARAMS_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read_write> cellStart: array<u32>;
@group(0) @binding(2) var<storage, read> blockSums: array<u32>;

@compute @workgroup_size(256)
fn main(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(workgroup_id) wid: vec3<u32>){
  let off = blockSums[wid.x];
  let a = wid.x * 512u + 2u * lid.x;
  if (a < P.numCells) { cellStart[a] = cellStart[a] + off; }
  if (a + 1u < P.numCells) { cellStart[a + 1u] = cellStart[a + 1u] + off; }
  if (wid.x == 0u && lid.x == 0u) { cellStart[P.numCells] = P.n; }
}
`;

// Scatter into cell order: particlesB[cellStart[cell] + rank] = particlesA[i].
export const SCATTER_WGSL = PARAMS_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> src: array<Particle>;
@group(0) @binding(2) var<storage, read_write> dst: array<Particle>;
@group(0) @binding(3) var<storage, read> cellStart: array<u32>;
@group(0) @binding(4) var<storage, read> cellOf: array<u32>;
@group(0) @binding(5) var<storage, read> rank: array<u32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>){
  let i = gid.x;
  if (i >= P.n) { return; }
  dst[cellStart[cellOf[i]] + rank[i]] = src[i];
}
`;

// Force + integrate: one thread per sorted index i. Mirrors the CPU step()
// (js/cpu-engine.js) in the same order: pair forces, stir, integration, walls,
// clamp, inelastic edge stop. The CPU applies each pair force to both
// particles via a half-stencil; here thread i scans the full 3x3 neighborhood
// (its own cell included) and accumulates only its own force from its own
// matrix row, which gives the same force on i.
// Rescale: multiply every position by k when the tank changes size, clamped
// inside the new tank like the force pass's edge clamp. Own uniform, so it
// doesn't depend on Params being current.
export const RESCALE_WGSL = /* wgsl */`
struct Rescale { k: f32, hiX: f32, hiY: f32, n: u32 }
struct Particle { pos: vec2<f32>, vel: vec2<f32>, kind: u32, pad: u32 }
@group(0) @binding(0) var<uniform> S: Rescale;
@group(0) @binding(1) var<storage, read_write> parts: array<Particle>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>){
  let i = gid.x;
  if (i >= S.n) { return; }
  parts[i].pos = clamp(parts[i].pos * S.k, vec2<f32>(2.0), vec2<f32>(S.hiX, S.hiY));
}
`;

export const FORCE_WGSL = PARAMS_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> src: array<Particle>;
@group(0) @binding(2) var<storage, read_write> dst: array<Particle>;
@group(0) @binding(3) var<storage, read> cellStart: array<u32>;
@group(0) @binding(4) var<storage, read> nearRule: array<f32>;
@group(0) @binding(5) var<storage, read> farRule: array<f32>;
@group(0) @binding(6) var<storage, read> mass: array<f32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>){
  let i = gid.x;
  if (i >= P.n) { return; }
  let me = src[i];
  let pos = me.pos;
  var vel = me.vel;
  let ki = me.kind;
  let row = ki * P.groupCount;
  let reach2 = P.reach * P.reach;

  let cx = i32(clamp(floor(pos.x * P.invCellSize), 0.0, f32(P.cols - 1u)));
  let cy = i32(clamp(floor(pos.y * P.invCellSize), 0.0, f32(P.rows - 1u)));
  let cols = i32(P.cols);
  let rows = i32(P.rows);
  var force = vec2<f32>(0.0, 0.0);
  for (var oy = -1; oy <= 1; oy++){
    let ny = cy + oy;
    if (ny < 0 || ny >= rows) { continue; }
    for (var ox = -1; ox <= 1; ox++){
      let nx = cx + ox;
      if (nx < 0 || nx >= cols) { continue; }
      let c = u32(ny * cols + nx);
      let end = cellStart[c + 1u];
      for (var j = cellStart[c]; j < end; j++){
        let o = src[j];
        let dd = o.pos - pos;
        let d2 = dot(dd, dd);
        if (d2 > reach2 || d2 < 0.0001) { continue; }
        let d = sqrt(d2);
        let invD = 1.0 / d;
        var f: f32;
        if (d < P.collisionR){
          f = d * P.invCol - 1.0;
        } else if (d < P.mid){
          let t = (d - P.collisionR) * P.invMidSpan;
          f = nearRule[row + o.kind] * (1.0 - abs(2.0 * t - 1.0));
        } else {
          let t = (d - P.mid) * P.invFarSpan;
          f = farRule[row + o.kind] * (1.0 - abs(2.0 * t - 1.0));
        }
        force += dd * (f * invD);
      }
    }
  }

  // pointer stir (tangential swirl), applied to velocity before integration
  if (P.stirActive != 0u){
    let ds = pos - vec2<f32>(P.stirX, P.stirY);
    let d2b = dot(ds, ds);
    if (d2b < P.stirRadius * P.stirRadius && d2b > 1.0){
      let db = sqrt(d2b);
      let falloff = 1.0 - db / P.stirRadius;
      let u = ds * (1.0 / db);
      let sAcc = (P.stirStrength / mass[ki]) * falloff;
      vel.x += -u.y * sAcc;
      vel.y += u.x * sAcc;
    }
  }

  vel = (vel + force * (P.forceScale / mass[ki])) * P.momentum;
  let np = pos + vel;
  let hi = vec2<f32>(P.worldW, P.worldH);
  let keep = 1.0 - P.wallDamp;
  let wf = P.wallForce * 0.1;
  if (np.x < P.wallMargin){ vel.x += (P.wallMargin - np.x) * wf; if (vel.x < 0.0) { vel.x *= keep; } }
  if (np.x > hi.x - P.wallMargin){ vel.x -= (np.x - (hi.x - P.wallMargin)) * wf; if (vel.x > 0.0) { vel.x *= keep; } }
  if (np.y < P.wallMargin){ vel.y += (P.wallMargin - np.y) * wf; if (vel.y < 0.0) { vel.y *= keep; } }
  if (np.y > hi.y - P.wallMargin){ vel.y -= (np.y - (hi.y - P.wallMargin)) * wf; if (vel.y > 0.0) { vel.y *= keep; } }

  let outPos = min(hi - vec2<f32>(2.0), max(vec2<f32>(2.0), pos + vel));
  if (outPos.x <= 2.0 && vel.x < 0.0) { vel.x = 0.0; }
  if (outPos.x >= hi.x - 2.0 && vel.x > 0.0) { vel.x = 0.0; }
  if (outPos.y <= 2.0 && vel.y < 0.0) { vel.y = 0.0; }
  if (outPos.y >= hi.y - 2.0 && vel.y > 0.0) { vel.y = 0.0; }
  dst[i] = Particle(outPos, vel, ki, 0u);
}
`;

// Render pass. One uniform block (R) drives all three pipelines:
// scale/ox/oy map world units to device pixels (dpr * camera), canvasW/H are
// the trail texture size in device pixels. Palette is indexed by kind % MAX_GROUPS.
// 16 + 4*MAX_GROUPS words (192 bytes at 8 groups); the packing in gpu-engine.js (draw) must match.
export const RENDER_WGSL = /* wgsl */`
struct Render {
  scale: f32, ox: f32, oy: f32, dotR: f32,
  canvasW: f32, canvasH: f32, ringR: f32, ringHalf: f32,
  stirX: f32, stirY: f32, pad0: f32, pad1: f32,
  bg: vec4<f32>,
  palette: array<vec4<f32>, ${MAX_GROUPS}>,
}
struct Particle { pos: vec2<f32>, vel: vec2<f32>, kind: u32, pad: u32 }
@group(0) @binding(0) var<uniform> R: Render;
@group(0) @binding(1) var<storage, read> particles: array<Particle>;

fn corner(v: u32) -> vec2<f32> {
  // two triangles covering [-1,1]^2
  var c = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(-1.0, 1.0),
    vec2<f32>(-1.0, 1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0));
  return c[v];
}
// device pixel position (y down) -> clip space
fn toClip(p: vec2<f32>) -> vec4<f32> {
  return vec4<f32>(p.x / R.canvasW * 2.0 - 1.0, 1.0 - p.y / R.canvasH * 2.0, 0.0, 1.0);
}

// Fade: full-screen triangle, background color at alpha 1 - trailAlpha.
@vertex
fn fadeVs(@builtin(vertex_index) v: u32) -> @builtin(position) vec4<f32> {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  return vec4<f32>(p[v], 0.0, 1.0);
}
@fragment
fn fadeFs() -> @location(0) vec4<f32> { return R.bg; }

// Dots: one quad per particle, soft one-pixel edge.
struct DotOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) local: vec2<f32>,
  @location(1) @interpolate(flat) color: vec3<f32>,
}
@vertex
fn dotVs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> DotOut {
  let p = particles[i];
  let c = corner(v);
  let half = R.dotR + 1.0;
  let center = p.pos * R.scale + vec2<f32>(R.ox, R.oy);
  var o: DotOut;
  o.pos = toClip(center + c * half);
  o.local = c * half;
  o.color = R.palette[p.kind % ${MAX_GROUPS}u].rgb;
  return o;
}
@fragment
fn dotFs(in: DotOut) -> @location(0) vec4<f32> {
  let a = clamp(R.dotR + 0.5 - length(in.local), 0.0, 1.0);
  return vec4<f32>(in.color, a);
}

// Stir ring: one quad around the pointer, coverage from distance to the ring.
struct RingOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) local: vec2<f32>,
}
@vertex
fn ringVs(@builtin(vertex_index) v: u32) -> RingOut {
  let c = corner(v);
  let half = R.ringR + R.ringHalf + 1.0;
  let center = vec2<f32>(R.stirX, R.stirY) * R.scale + vec2<f32>(R.ox, R.oy);
  var o: RingOut;
  o.pos = toClip(center + c * half);
  o.local = c * half;
  return o;
}
@fragment
fn ringFs(in: RingOut) -> @location(0) vec4<f32> {
  let d = abs(length(in.local) - R.ringR);
  let a = clamp(R.ringHalf + 0.5 - d, 0.0, 1.0) * 0.35;
  return vec4<f32>(140.0 / 255.0, 140.0 / 255.0, 140.0 / 255.0, a);
}
`;

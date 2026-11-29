// WGSL source strings, exported by name.

// Params uniform, shared by every pass. 24 words = 96 bytes; the JS packing
// in gpu-engine.js (writeParams) must match this order.
export const PARAMS_WGSL = /* wgsl */`
struct Params {
  worldW: f32, worldH: f32, cellSize: f32, invCellSize: f32,
  cols: u32, rows: u32, n: u32, groupCount: u32,
  reach: f32, collisionR: f32, mid: f32, momentum: f32,
  forceScale: f32, wallMargin: f32, wallForce: f32, wallDamp: f32,
  stirX: f32, stirY: f32, stirRadius: f32, stirStrength: f32,
  stirActive: u32, numCells: u32, pad0: u32, pad1: u32,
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

// Scan level 1: each 256-thread workgroup does a Blelloch exclusive scan of
// 512 counts, writes the block total to blockSums.
export const SCAN_BLOCKS_WGSL = PARAMS_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read_write> cellCount: array<atomic<u32>>;
@group(0) @binding(2) var<storage, read_write> cellStart: array<u32>;
@group(0) @binding(3) var<storage, read_write> blockSums: array<u32>;

var<workgroup> tmp: array<u32, 512>;

@compute @workgroup_size(256)
fn main(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(workgroup_id) wid: vec3<u32>){
  let t = lid.x;
  let base = wid.x * 512u;
  let a = base + 2u * t;
  let b = a + 1u;
  tmp[2u * t]      = select(0u, atomicLoad(&cellCount[a]), a < P.numCells);
  tmp[2u * t + 1u] = select(0u, atomicLoad(&cellCount[b]), b < P.numCells);
  // up-sweep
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
  if (t == 0u){
    blockSums[wid.x] = tmp[511];
    tmp[511] = 0u;
  }
  // down-sweep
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
  if (a < P.numCells) { cellStart[a] = tmp[2u * t]; }
  if (b < P.numCells) { cellStart[b] = tmp[2u * t + 1u]; }
}
`;

// Scan level 2: one workgroup exclusive-scans the block totals in place
// (at most 512 blocks; 90,000 cells need 176).
export const SCAN_TOTALS_WGSL = PARAMS_WGSL + /* wgsl */`
@group(0) @binding(0) var<storage, read_write> blockSums: array<u32>;

var<workgroup> tmp: array<u32, 512>;

@compute @workgroup_size(256)
fn main(@builtin(local_invocation_id) lid: vec3<u32>){
  let t = lid.x;
  // blockSums is allocated with 512 entries; unused tail entries are never
  // read back, so stale values there only affect unused outputs.
  tmp[2u * t]      = blockSums[2u * t];
  tmp[2u * t + 1u] = blockSums[2u * t + 1u];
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

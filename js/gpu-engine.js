// WebGPU engine behind the Engine interface. Particles live in two storage
// buffers of 24-byte records: pos vec2<f32> @0, vel vec2<f32> @8, kind u32
// @16, 4 bytes padding. particlesA is the integration output (also drawn);
// particlesB holds the cell-sorted copy. Compute and render passes arrive in
// later tasks. Each step() bins particles into a uniform grid (atomic counts),
// exclusive-scans the counts into cellStart, and scatters A into B in cell order.
import { view } from './camera.js';
import {
  state, rules, world, pointer, gridDims,
  COLLISION_R, STIR_RADIUS, STIR_STRENGTH,
  WALL_MARGIN, WALL_FORCE, WALL_DAMP, FORCE_SCALE
} from './sim.js';
import {
  BIN_WGSL, SCAN_BLOCKS_WGSL, SCAN_TOTALS_WGSL, SCAN_ADD_WGSL, SCATTER_WGSL
} from './gpu-shaders.js';

export const PARTICLE_BYTES = 24;

export async function createGpuEngine(canvas){
  try {
    if (!navigator.gpu) return { ok: false, reason: 'WebGPU not supported' };
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return { ok: false, reason: 'No WebGPU adapter' };
    const device = await adapter.requestDevice();
    const context = canvas.getContext('webgpu');
    if (!context) return { ok: false, reason: 'No WebGPU canvas context' };
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'opaque' });
    return { ok: true, engine: makeEngine(canvas, device, context, format) };
  } catch (e) {
    return { ok: false, reason: String(e && e.message || e) };
  }
}

function makeEngine(canvas, device, context, format){
  const STORAGE = GPUBufferUsage.STORAGE;
  let n = 0, capacity = 0;
  let particlesA = null, particlesB = null;
  // Commands recorded by step() and later passes; submitted by flush()/draw().
  let encoder = null;

  // Grid storage (setGrid) and per-particle sort scratch (allocate).
  let cols = 1, rows = 1, numCells = 1, numBlocks = 1;
  let cellCount = null, cellStart = null, blockSums = null;
  let cellOf = null, rank = null;
  let bindGroups = null;     // rebuilt lazily whenever a buffer is replaced
  let paramsDirty = true;    // upload params on the first step since a submit
  const paramsBuf = device.createBuffer({ label: 'params', size: 96,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const paramsData = new ArrayBuffer(96);
  const pf = new Float32Array(paramsData), pu = new Uint32Array(paramsData);

  const pipe = (label, code) => device.createComputePipeline({ label, layout: 'auto',
    compute: { module: device.createShaderModule({ label, code }), entryPoint: 'main' } });
  const binPipe = pipe('bin', BIN_WGSL);
  const scanBlocksPipe = pipe('scanBlocks', SCAN_BLOCKS_WGSL);
  const scanTotalsPipe = pipe('scanTotals', SCAN_TOTALS_WGSL);
  const scanAddPipe = pipe('scanAdd', SCAN_ADD_WGSL);
  const scatterPipe = pipe('scatter', SCATTER_WGSL);

  function storage(label, bytes, extra = 0){
    return device.createBuffer({ label, size: Math.max(16, bytes), usage: STORAGE | extra });
  }

  function allocate(cap){
    if (particlesA) particlesA.destroy();
    if (particlesB) particlesB.destroy();
    if (cellOf) cellOf.destroy();
    if (rank) rank.destroy();
    capacity = cap;
    bindGroups = null;
    cellOf = storage('cellOf', cap * 4);
    rank = storage('rank', cap * 4);
    const size = Math.max(PARTICLE_BYTES, cap * PARTICLE_BYTES);
    particlesA = device.createBuffer({ label: 'particlesA', size,
      usage: STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    particlesB = device.createBuffer({ label: 'particlesB', size,
      usage: STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
  }

  function load(colony){
    submit();  // anything recorded against the old contents is stale
    n = colony.n;
    paramsDirty = true;
    if (n > capacity) allocate(n);
    const f = new Float32Array(Math.max(1, n) * 6);
    const u = new Uint32Array(f.buffer);
    for (let i = 0; i < n; i++){
      const o = i * 6;
      f[o] = colony.px[i]; f[o+1] = colony.py[i];
      f[o+2] = colony.vx[i]; f[o+3] = colony.vy[i];
      u[o+4] = colony.kind[i];
    }
    device.queue.writeBuffer(particlesA, 0, f, 0, n * 6);
  }

  function setGrid(){
    const dims = gridDims();
    if (dims.cols * dims.rows > 512 * 512)
      throw new Error('grid too large: ' + dims.cols + ' x ' + dims.rows);
    submit();  // pending passes may reference the buffers replaced below
    cols = dims.cols; rows = dims.rows;
    numCells = cols * rows;
    numBlocks = Math.ceil(numCells / 512);
    for (const b of [cellCount, cellStart, blockSums]) if (b) b.destroy();
    cellCount = storage('cellCount', numCells * 4, GPUBufferUsage.COPY_DST);
    cellStart = storage('cellStart', (numCells + 1) * 4, GPUBufferUsage.COPY_SRC);
    blockSums = storage('blockSums', 512 * 4);   // level-2 scan reads 512 entries
    bindGroups = null;
    paramsDirty = true;
  }

  function writeParams(){
    const cellSize = gridDims().cellSize;
    const reach = state.reach;
    pf.set([world.w, world.h, cellSize, 1 / cellSize], 0);
    pu.set([cols, rows, n, state.groupCount], 4);
    pf.set([reach, COLLISION_R, COLLISION_R + (reach - COLLISION_R) * 0.5, state.momentum], 8);
    pf.set([FORCE_SCALE, WALL_MARGIN, WALL_FORCE, WALL_DAMP], 12);
    pf.set([pointer.x, pointer.y, STIR_RADIUS, STIR_STRENGTH], 16);
    pu.set([pointer.active ? 1 : 0, numCells, 0, 0], 20);
    device.queue.writeBuffer(paramsBuf, 0, paramsData);
  }

  function makeBindGroups(){
    const bg = (pipeline, buffers) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
      entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) });
    bindGroups = {
      bin: bg(binPipe, [paramsBuf, particlesA, cellCount, cellOf, rank]),
      scanBlocks: bg(scanBlocksPipe, [paramsBuf, cellCount, cellStart, blockSums]),
      scanTotals: bg(scanTotalsPipe, [blockSums]),
      scanAdd: bg(scanAddPipe, [paramsBuf, cellStart, blockSums]),
      scatter: bg(scatterPipe, [paramsBuf, particlesA, particlesB, cellStart, cellOf, rank])
    };
  }

  function step(){
    if (n === 0 || !cellCount || !particlesA) return;
    if (paramsDirty){ writeParams(); paramsDirty = false; }
    if (!bindGroups) makeBindGroups();
    const enc = getEncoder();
    enc.clearBuffer(cellCount);
    const pass = enc.beginComputePass({ label: 'sort' });
    const groups = Math.ceil(n / 64);
    pass.setPipeline(binPipe);        pass.setBindGroup(0, bindGroups.bin);        pass.dispatchWorkgroups(groups);
    pass.setPipeline(scanBlocksPipe); pass.setBindGroup(0, bindGroups.scanBlocks); pass.dispatchWorkgroups(numBlocks);
    pass.setPipeline(scanTotalsPipe); pass.setBindGroup(0, bindGroups.scanTotals); pass.dispatchWorkgroups(1);
    pass.setPipeline(scanAddPipe);    pass.setBindGroup(0, bindGroups.scanAdd);    pass.dispatchWorkgroups(numBlocks);
    pass.setPipeline(scatterPipe);    pass.setBindGroup(0, bindGroups.scatter);    pass.dispatchWorkgroups(groups);
    pass.end();
  }

  function getEncoder(){
    return encoder || (encoder = device.createCommandEncoder());
  }
  function submit(){
    if (!encoder) return;
    device.queue.submit([encoder.finish()]);
    encoder = null;
    paramsDirty = true;
  }

  // No rendering yet: just submit whatever was recorded this frame.
  function draw(){ submit(); }

  function resize(){
    canvas.width = Math.max(1, Math.round(view.w * view.dpr));
    canvas.height = Math.max(1, Math.round(view.h * view.dpr));
  }

  async function flush(){
    submit();
    await device.queue.onSubmittedWorkDone();
  }

  async function readParticles(){
    const count = n;   // load() may change n during the awaits below
    const bytes = count * PARTICLE_BYTES;
    const colony = { n: count, px: new Float32Array(count), py: new Float32Array(count),
      vx: new Float32Array(count), vy: new Float32Array(count), kind: new Uint8Array(count) };
    if (count === 0) return colony;
    const staging = device.createBuffer({ size: bytes,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    getEncoder().copyBufferToBuffer(particlesA, 0, staging, 0, bytes);
    await flush();
    await staging.mapAsync(GPUMapMode.READ);
    const f = new Float32Array(staging.getMappedRange().slice(0));
    const u = new Uint32Array(f.buffer);
    staging.unmap();
    staging.destroy();
    for (let i = 0; i < count; i++){
      const o = i * 6;
      colony.px[i] = f[o]; colony.py[i] = f[o+1];
      colony.vx[i] = f[o+2]; colony.vy[i] = f[o+3];
      colony.kind[i] = u[o+4];
    }
    return colony;
  }

  // Test readback: cellStart plus particlesB decoded into a Colony.
  async function grid(){
    const count = n, cells = numCells;
    const sorted = { n: count, px: new Float32Array(count), py: new Float32Array(count),
      vx: new Float32Array(count), vy: new Float32Array(count), kind: new Uint8Array(count) };
    const csBytes = (cells + 1) * 4, pBytes = count * PARTICLE_BYTES;
    const usage = GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST;
    const csStage = device.createBuffer({ size: csBytes, usage });
    const pStage = device.createBuffer({ size: Math.max(4, pBytes), usage });
    const enc = getEncoder();
    enc.copyBufferToBuffer(cellStart, 0, csStage, 0, csBytes);
    if (pBytes) enc.copyBufferToBuffer(particlesB, 0, pStage, 0, pBytes);
    await flush();
    await Promise.all([csStage.mapAsync(GPUMapMode.READ), pStage.mapAsync(GPUMapMode.READ)]);
    const cs = new Uint32Array(csStage.getMappedRange().slice(0));
    const f = new Float32Array(pStage.getMappedRange().slice(0, pBytes));
    const u = new Uint32Array(f.buffer);
    csStage.destroy(); pStage.destroy();
    for (let i = 0; i < count; i++){
      const o = i * 6;
      sorted.px[i] = f[o]; sorted.py[i] = f[o+1];
      sorted.vx[i] = f[o+2]; sorted.vy[i] = f[o+3];
      sorted.kind[i] = u[o+4];
    }
    return { cellStart: cs, sorted };
  }

  function destroy(){
    encoder = null;
    if (particlesA) particlesA.destroy();
    if (particlesB) particlesB.destroy();
    for (const b of [cellCount, cellStart, blockSums, cellOf, rank, paramsBuf]) if (b) b.destroy();
    cellCount = cellStart = blockSums = cellOf = rank = null;
    bindGroups = null;
    particlesA = particlesB = null;
    capacity = n = 0;
    device.destroy();
  }

  return {
    name: 'webgpu',
    device,   // exposed for tests only
    load, setGrid, step, draw, resize, flush, readParticles, grid, destroy
  };
}

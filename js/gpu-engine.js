// WebGPU engine behind the Engine interface (see js/engine.js). Particles live in two storage
// buffers of 24-byte records: pos vec2<f32> @0, vel vec2<f32> @8, kind u32
// @16, 4 bytes padding. particlesA is the integration output (also drawn);
// particlesB holds the cell-sorted copy. Each step() bins particles into a
// uniform grid (atomic counts), exclusive-scans the counts into cellStart, scatters A into B in cell order,
// then the force pass reads B and writes the integrated particles back to A.
// draw() fades a trail texture toward the background, draws the dots and the
// stir ring into it, copies it to the canvas and submits the frame's commands.
import { camera, view, stirRadius } from './camera.js';
import {
  state, rules, world, pointer, gridDims, makeColony, PALETTE, MAX_GROUPS,
  COLLISION_R,
  WALL_MARGIN, WALL_FORCE, WALL_DAMP, FORCE_SCALE
} from './sim.js';
import {
  BIN_WGSL, SCAN_BLOCKS_WGSL, SCAN_TOTALS_WGSL, SCAN_ADD_WGSL, SCATTER_WGSL, FORCE_WGSL, RESCALE_WGSL,
  RENDER_WGSL
} from './gpu-shaders.js';

export const PARTICLE_BYTES = 24;

// Fill a Colony's arrays from raw 24-byte particle records (f32 and u32 views
// of the same memory).
function decodeParticles(c, f, u){
  for (let i = 0; i < c.n; i++){
    const o = i * 6;
    c.px[i] = f[o]; c.py[i] = f[o+1];
    c.vx[i] = f[o+2]; c.vy[i] = f[o+3];
    c.kind[i] = u[o+4];
  }
}

// onLost(reason) is called when the device is lost for any reason other than
// this engine's own destroy().
export async function createGpuEngine(canvas, onLost){
  try {
    if (!navigator.gpu) return { ok: false, reason: 'WebGPU not supported' };
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return { ok: false, reason: 'No WebGPU adapter' };
    const device = await adapter.requestDevice();
    const context = canvas.getContext('webgpu');
    if (!context) return { ok: false, reason: 'No WebGPU canvas context' };
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'opaque',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST });
    // Shader and pipeline creation reports errors asynchronously; a browser
    // that rejects the WGSL must fall back to the CPU engine.
    device.pushErrorScope('validation');
    let engine = null, thrown = null, failed = false;
    const lost = (reason) => { if (!failed && onLost) onLost(reason); };   // our own destroy below is not a loss
    try { engine = makeEngine(canvas, device, context, format, lost); }
    catch (e) { thrown = e; }
    const err = await device.popErrorScope();
    if (thrown || err){
      failed = true;
      device.destroy();
      const msg = String((err && err.message) || (thrown && thrown.message) || 'shader validation failed');
      return { ok: false, reason: msg.split('\n')[0] };
    }
    return { ok: true, engine };
  } catch (e) {
    return { ok: false, reason: String(e && e.message || e) };
  }
}

function makeEngine(canvas, device, context, format, onLost){
  let intentional = false;
  device.lost.then((info) => {
    if (!intentional && onLost) onLost(info && (info.message || info.reason) || 'lost');
  });
  const STORAGE = GPUBufferUsage.STORAGE;
  let n = 0, capacity = 0;
  let particlesA = null, particlesB = null;
  // Commands recorded by step() and later passes; submitted by flush()/draw().
  let encoder = null;

  // Grid storage (setGrid) and per-particle sort scratch (allocate).
  let cols = 1, rows = 1, numCells = 1, numBlocks = 1, cellSize = 20, invCellSize = 1 / 20;
  let cellCount = null, cellStart = null, blockSums = null;
  let cellOf = null, rank = null;
  let bindGroups = null;     // rebuilt lazily whenever a buffer is replaced
  let paramsDirty = true;    // upload params and rules on the first step since a submit
  let ruleGroups = 0;        // groupCount the near/far/mass buffers are sized for
  let nearBuf = null, farBuf = null, massBuf = null;
  const paramsBuf = device.createBuffer({ label: 'params', size: 112,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const paramsData = new ArrayBuffer(112);
  const pf = new Float32Array(paramsData), pu = new Uint32Array(paramsData);

  const pipe = (label, code) => device.createComputePipeline({ label, layout: 'auto',
    compute: { module: device.createShaderModule({ label, code }), entryPoint: 'main' } });
  const binPipe = pipe('bin', BIN_WGSL);
  const scanBlocksPipe = pipe('scanBlocks', SCAN_BLOCKS_WGSL);
  const scanTotalsPipe = pipe('scanTotals', SCAN_TOTALS_WGSL);
  const scanAddPipe = pipe('scanAdd', SCAN_ADD_WGSL);
  const scatterPipe = pipe('scatter', SCATTER_WGSL);
  const forcePipe = pipe('force', FORCE_WGSL);
  const rescalePipe = pipe('rescale', RESCALE_WGSL);
  const rescaleBuf = device.createBuffer({ label: 'rescale', size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  // Render state: trail texture (recreated by resize), one uniform block and
  // three pipelines from one module. All blend with src-alpha / one-minus-src-alpha
  // on color and leave destination alpha alone.
  let trail = null, trailView = null, trailFresh = true;
  const renderBuf = device.createBuffer({ label: 'render', size: (16 + 4 * MAX_GROUPS) * 4,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const renderData = new Float32Array(16 + 4 * MAX_GROUPS);
  PALETTE.forEach((c, i) => {
    const v = parseInt(c.hex.slice(1), 16);
    renderData.set([(v >> 16 & 255) / 255, (v >> 8 & 255) / 255, (v & 255) / 255, 1], 16 + i * 4);
  });
  const renderModule = device.createShaderModule({ label: 'render', code: RENDER_WGSL });
  const blend = { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                  alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' } };
  const renderPipe = (label, vs, fs) => device.createRenderPipeline({ label, layout: 'auto',
    vertex: { module: renderModule, entryPoint: vs },
    fragment: { module: renderModule, entryPoint: fs, targets: [{ format, blend }] },
    primitive: { topology: 'triangle-list' } });
  const fadePipe = renderPipe('fade', 'fadeVs', 'fadeFs');
  const dotPipe = renderPipe('dots', 'dotVs', 'dotFs');
  const ringPipe = renderPipe('ring', 'ringVs', 'ringFs');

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
    dotBG = null;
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
    if (n > capacity) allocate(Math.max(n, Math.ceil(capacity * 1.5)));   // geometric, so slider drags don't reallocate every step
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
    cellSize = dims.cellSize; invCellSize = 1 / dims.cellSize;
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
    const reach = state.reach;
    const mid = COLLISION_R + (reach - COLLISION_R) * 0.5;
    pf.set([world.w, world.h, cellSize, invCellSize], 0);
    pu.set([cols, rows, n, state.groupCount], 4);
    pf.set([reach, COLLISION_R, mid, state.momentum], 8);
    pf.set([FORCE_SCALE, WALL_MARGIN, WALL_FORCE, WALL_DAMP], 12);
    pf.set([pointer.x, pointer.y, stirRadius(), state.stirStrength], 16);
    pu.set([pointer.active ? 1 : 0, numCells, 0, 0], 20);
    pf.set([1 / COLLISION_R, 1 / (mid - COLLISION_R), 1 / (reach - mid), 0], 24);
    device.queue.writeBuffer(paramsBuf, 0, paramsData);
    // groupCount varies per colony: resize the rule buffers (and bind groups) to match
    const g = state.groupCount;
    if (g !== ruleGroups || !nearBuf){
      for (const b of [nearBuf, farBuf, massBuf]) if (b) b.destroy();
      const COPY = GPUBufferUsage.COPY_DST;
      nearBuf = storage('near', g * g * 4, COPY);
      farBuf = storage('far', g * g * 4, COPY);
      massBuf = storage('mass', g * 4, COPY);
      ruleGroups = g;
      bindGroups = null;
    }
    device.queue.writeBuffer(nearBuf, 0, rules.near, 0, g * g);
    device.queue.writeBuffer(farBuf, 0, rules.far, 0, g * g);
    device.queue.writeBuffer(massBuf, 0, rules.mass, 0, g);
  }

  function makeBindGroups(){
    const bg = (pipeline, buffers) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
      entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) });
    bindGroups = {
      bin: bg(binPipe, [paramsBuf, particlesA, cellCount, cellOf, rank]),
      scanBlocks: bg(scanBlocksPipe, [paramsBuf, cellCount, cellStart, blockSums]),
      scanTotals: bg(scanTotalsPipe, [blockSums]),
      scanAdd: bg(scanAddPipe, [paramsBuf, cellStart, blockSums]),
      scatter: bg(scatterPipe, [paramsBuf, particlesA, particlesB, cellStart, cellOf, rank]),
      force: bg(forcePipe, [paramsBuf, particlesB, particlesA, cellStart, nearBuf, farBuf, massBuf]),
      rescale: bg(rescalePipe, [rescaleBuf, particlesA])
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
    pass.setPipeline(forcePipe);      pass.setBindGroup(0, bindGroups.force);      pass.dispatchWorkgroups(groups);
    pass.end();
  }

  // Submitted right away: the uniform is written through the queue, so a
  // second rescale before the frame's submit would overwrite this one's k.
  function rescale(k){
    if (n === 0 || !particlesA || !cellCount) return;
    if (paramsDirty){ writeParams(); paramsDirty = false; }   // bind groups need the rule buffers
    if (!bindGroups) makeBindGroups();
    const u = new ArrayBuffer(16);
    new Float32Array(u, 0, 3).set([k, world.w - 2, world.h - 2]);
    new Uint32Array(u, 12, 1)[0] = n;
    device.queue.writeBuffer(rescaleBuf, 0, u);
    const pass = getEncoder().beginComputePass({ label: 'rescale' });
    pass.setPipeline(rescalePipe); pass.setBindGroup(0, bindGroups.rescale); pass.dispatchWorkgroups(Math.ceil(n / 64));
    pass.end();
    submit();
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

  const uni = { binding: 0, resource: { buffer: renderBuf } };
  const fadeBG = device.createBindGroup({ layout: fadePipe.getBindGroupLayout(0), entries: [uni] });
  const ringBG = device.createBindGroup({ layout: ringPipe.getBindGroupLayout(0), entries: [uni] });
  let dotBG = null;   // reads particlesA, so rebuilt when allocate() replaces it

  // Record the render passes and submit everything recorded since the last
  // submit (steps included): one submit per frame.
  function draw(frame){
    if (!trail){ submit(); return; }
    const s = view.dpr * camera.zoom;
    renderData.set([s, view.dpr * (view.w / 2 - camera.cx * camera.zoom),
      view.dpr * (view.h / 2 - camera.cy * camera.zoom), Math.max(1.6 * s, 0.75),
      trail.width, trail.height, stirRadius() * s, view.dpr / 2,
      pointer.x, pointer.y, 0, 0,
      frame.bg[0] / 255, frame.bg[1] / 255, frame.bg[2] / 255, 1 - frame.trailAlpha], 0);
    device.queue.writeBuffer(renderBuf, 0, renderData);
    if (n > 0 && !dotBG) dotBG = device.createBindGroup({ layout: dotPipe.getBindGroupLayout(0),
      entries: [uni, { binding: 1, resource: { buffer: particlesA } }] });
    const enc = getEncoder();
    const clear = trailFresh;
    trailFresh = false;
    const pass = enc.beginRenderPass({ label: 'draw', colorAttachments: [{
      view: trailView,
      loadOp: clear ? 'clear' : 'load',
      clearValue: { r: frame.bg[0] / 255, g: frame.bg[1] / 255, b: frame.bg[2] / 255, a: 1 },
      storeOp: 'store' }] });
    if (!clear){
      pass.setPipeline(fadePipe); pass.setBindGroup(0, fadeBG); pass.draw(3);
    }
    if (n > 0){
      pass.setPipeline(dotPipe); pass.setBindGroup(0, dotBG); pass.draw(6, n);
    }
    if (pointer.active){
      pass.setPipeline(ringPipe); pass.setBindGroup(0, ringBG); pass.draw(6);
    }
    pass.end();
    enc.copyTextureToTexture({ texture: trail }, { texture: context.getCurrentTexture() },
      [trail.width, trail.height]);
    submit();
  }

  function resize(){
    const w = Math.round(view.w * view.dpr), h = Math.round(view.h * view.dpr);
    if (w < 1 || h < 1) return;   // never create a zero-size texture
    canvas.width = w;
    canvas.height = h;
    if (trail) trail.destroy();
    trail = device.createTexture({ label: 'trail', size: [w, h], format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    trailView = trail.createView();
    trailFresh = true;
  }

  async function flush(){
    submit();
    await device.queue.onSubmittedWorkDone();
  }

  async function readParticles(){
    const count = n;   // load() may change n during the awaits below
    const bytes = count * PARTICLE_BYTES;
    const colony = makeColony(count);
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
    decodeParticles(colony, f, u);
    return colony;
  }

  // Test readback: cellStart plus particlesB decoded into a Colony.
  async function grid(){
    const count = n, cells = numCells;
    const sorted = makeColony(count);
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
    decodeParticles(sorted, f, u);
    return { cellStart: cs, sorted };
  }

  function destroy(){
    encoder = null;
    if (trail) trail.destroy();
    trail = trailView = null;
    dotBG = null;
    if (particlesA) particlesA.destroy();
    if (particlesB) particlesB.destroy();
    for (const b of [cellCount, cellStart, blockSums, cellOf, rank, paramsBuf, renderBuf, nearBuf, farBuf, massBuf]) if (b) b.destroy();
    cellCount = cellStart = blockSums = cellOf = rank = nearBuf = farBuf = massBuf = null;
    bindGroups = null;
    particlesA = particlesB = null;
    capacity = n = 0;
    intentional = true;
    device.destroy();
  }

  return {
    name: 'webgpu',
    device,   // exposed for tests only
    load, setGrid, step, draw, resize, rescale, flush, readParticles, grid, destroy
  };
}

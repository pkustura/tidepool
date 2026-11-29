// WebGPU engine behind the Engine interface. Particles live in two storage
// buffers of 24-byte records: pos vec2<f32> @0, vel vec2<f32> @8, kind u32
// @16, 4 bytes padding. particlesA is the integration output (also drawn);
// particlesB holds the cell-sorted copy. Compute and render passes arrive in
// later tasks.
import { view } from './camera.js';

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

  function allocate(cap){
    if (particlesA) particlesA.destroy();
    if (particlesB) particlesB.destroy();
    capacity = cap;
    const size = Math.max(PARTICLE_BYTES, cap * PARTICLE_BYTES);
    particlesA = device.createBuffer({ label: 'particlesA', size,
      usage: STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    particlesB = device.createBuffer({ label: 'particlesB', size,
      usage: STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
  }

  function load(colony){
    submit();  // anything recorded against the old contents is stale
    n = colony.n;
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

  function setGrid(){}   // cell storage arrives with the compute passes
  function step(){}

  function getEncoder(){
    return encoder || (encoder = device.createCommandEncoder());
  }
  function submit(){
    if (!encoder) return;
    device.queue.submit([encoder.finish()]);
    encoder = null;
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

  function destroy(){
    encoder = null;
    if (particlesA) particlesA.destroy();
    if (particlesB) particlesB.destroy();
    particlesA = particlesB = null;
    capacity = n = 0;
    device.destroy();
  }

  return {
    name: 'webgpu',
    device,   // exposed for tests only
    load, setGrid, step, draw, resize, flush, readParticles, destroy
  };
}

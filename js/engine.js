// Shared types, documented here and imported by nothing. Both engines
// (cpu-engine.js, gpu-engine.js) implement the Engine interface below.
//
// Colony: one engine-independent snapshot of particles; build one with
// makeColony(n) in sim.js.
//   { n: number,
//     px: Float32Array, py: Float32Array,   // world position
//     vx: Float32Array, vy: Float32Array,   // velocity
//     kind: Uint8Array }                    // group index, < state.groupCount
//
// Engine:
//   name: 'cpu' | 'webgpu'
//   load(colony): void          copies; allocates for colony.n
//   setGrid(): void             reads gridDims(); reallocates cell storage
//   step(): void                one fixed step; GPU records into the frame's encoder
//   draw({ trailAlpha, bg }): void
//                               bg is [r,g,b] 0-255; reads camera, view, pointer;
//                               GPU submits the frame's commands
//   resize(): void              reads view { w, h, dpr }; sizes its own canvas
//   flush(): Promise<void>      GPU: submit pending work, await onSubmittedWorkDone
//   rescale(k): void            multiplies every position by k, clamped inside
//                               the current world; done before the next step
//                               or draw, with no readback
//   readParticles(): Promise<Colony>
//                               copy of the current particles, in engine order
//   destroy(): void

// CPU engine: counting-sort spatial grid + pairwise forces on typed arrays,
// drawn with Canvas 2D. This is the reference implementation; the WebGPU
// engine must match its physics. See js/engine.js for the Engine interface.
import {
  state, rules, world, pointer, gridDims, makeColony, PALETTE,
  COLLISION_R,
  WALL_MARGIN, WALL_FORCE, WALL_DAMP, FORCE_SCALE
} from './sim.js';
import { camera, view, stirRadius } from './camera.js';

// Half-stencil: 4 of the 8 neighbor directions, chosen so every pair of
// adjacent cells is covered by exactly one of them (E/W, SE/NW, S/N,
// SW/NE are opposite pairs — this set picks exactly one from each). Lets
// step() visit each cell-pair once instead of visiting all 8 and
// discarding half the candidates via an index check.
const HALF_STENCIL = [[1,0],[1,1],[0,1],[-1,1]];

export function createCpuEngine(canvas){
  const ctx = canvas.getContext('2d');

  let px, py, vx, vy, kind, n = 0;
  // Force accumulators — reused across frames (zeroed, not reallocated)
  // to avoid a fresh N-length allocation twice per step at high population.
  let fx, fy;
  // Ping-pong scratch for step()'s counting sort: every frame, particles
  // are physically rebucketed into cell order for cache locality, scattered
  // into these before px/py/vx/vy/kind swap references with them. cellOf
  // holds each particle's cell index for the duration of that sort.
  let pxB, pyB, vxB, vyB, kindB, cellOf;

  // CSR-style grid: cellStart[c]..cellStart[c+1] is the range, in the
  // current frame's cell-sorted particle arrays, belonging to cell c.
  // Rebuilt fresh every step() call via counting sort (see step()); cursor
  // is scratch used only during that sort's scatter pass.
  let invCellSize, cols, rows, cellStart, cursor;

  function load(colony){
    n = colony.n;
    px = colony.px.slice(0, n); py = colony.py.slice(0, n);
    vx = colony.vx.slice(0, n); vy = colony.vy.slice(0, n);
    kind = colony.kind.slice(0, n);
    fx = new Float32Array(n); fy = new Float32Array(n);
    pxB = new Float32Array(n); pyB = new Float32Array(n);
    vxB = new Float32Array(n); vyB = new Float32Array(n);
    kindB = new Uint8Array(n);
    cellOf = new Int32Array(n);
  }

  function setGrid(){
    const dims = gridDims();
    invCellSize = 1/dims.cellSize;
    cols = dims.cols;
    rows = dims.rows;
    const numCells = cols*rows;
    cellStart = new Int32Array(numCells+1);
    cursor = new Int32Array(numCells);
  }

  function cellIndex(x,y){
    const cx = Math.min(cols-1, Math.max(0, (x*invCellSize)|0));
    const cy = Math.min(rows-1, Math.max(0, (y*invCellSize)|0));
    return cy*cols+cx;
  }

  function step(){
    const reach = state.reach;
    const reach2 = reach*reach;
    const col = COLLISION_R;
    const mid = col + (reach-col)*0.5;
    const mom = state.momentum;
    const count = state.groupCount;
    const worldW = world.w, worldH = world.h;
    const ruleNear = rules.near, ruleFar = rules.far;

    // Precomputed inverses, constant for the whole step: lets the pair
    // kernel below replace a division with a multiply for the collision
    // ramp and both band interpolants.
    const invCol = 1/col;
    const invMidSpan = 1/(mid-col);
    const invFarSpan = 1/(reach-mid);

    // Group-indexed accel scalars (F/m), rebuilt every step — groupCount
    // is at most MAX_GROUPS (8), so this is cheap, and it can't go stale if a mass
    // slider was dragged mid-frame the way a cached version could.
    const accel = new Float32Array(count);
    for (let g=0; g<count; g++) accel[g] = FORCE_SCALE/rules.mass[g];

    // Hot-path locals declared once and reassigned across iterations
    // (never re-declared per iteration) — same reuse discipline `var`
    // gave us for free, kept explicit here since this loop runs
    // millions of times per step at high population.
    let i, ki, si, pxi, pyi, fxi, fyi;
    let ny, nx, j, ddx, ddy, d2, d, invD, fij, fji, sij, sji;
    let rep, t, tri, t2, tri2, oi, neighCount;
    let start, end, neighStart, neighEnd, cellId, c, dest;
    const neighRange = new Int32Array(8); // [start0,end0, start1,end1, ...]
    const numCells = cols*rows;

    // Counting sort: find each particle's current cell, prefix-sum to get
    // per-cell ranges, then physically scatter px/py/vx/vy/kind into cell
    // order (via the pxB/pyB/vxB/vyB/kindB scratch, swapped in after). This
    // replaces the old array-of-JS-arrays buckets (built fresh via N
    // `.push()` calls every frame) with one flat, contiguous layout, and
    // lets the force loop below read same-cell and neighbor-cell particles
    // as a straight typed-array scan instead of chasing per-cell arrays.
    //
    // Because the scatter is stable but the *input* order it's stable
    // relative to is last frame's already-reordered layout (not each
    // particle's original absolute index), the pairs below accumulate in
    // a different sequence than the pre-CSR version from the second frame
    // on. Floating-point addition isn't associative, so this changes
    // exact trajectories — same category as the division changes earlier
    // in this file, verified by running the sim, not by diffing output.
    cellStart.fill(0);
    for (i=0;i<n;i++){
      c = cellIndex(px[i], py[i]);
      cellOf[i] = c;
      cellStart[c+1]++;
    }
    for (c=1;c<=numCells;c++) cellStart[c] += cellStart[c-1];
    cursor.set(cellStart.subarray(0, numCells));
    for (i=0;i<n;i++){
      c = cellOf[i];
      dest = cursor[c]++;
      pxB[dest] = px[i]; pyB[dest] = py[i];
      vxB[dest] = vx[i]; vyB[dest] = vy[i];
      kindB[dest] = kind[i];
    }
    let tmp;
    tmp = px; px = pxB; pxB = tmp;
    tmp = py; py = pyB; pyB = tmp;
    tmp = vx; vx = vxB; vxB = tmp;
    tmp = vy; vy = vyB; vyB = tmp;
    tmp = kind; kind = kindB; kindB = tmp;

    fx.fill(0);
    fy.fill(0);

    for (let cy=0; cy<rows; cy++){
      for (let cx=0; cx<cols; cx++){
        cellId = cy*cols+cx;
        start = cellStart[cellId]; end = cellStart[cellId+1];
        if (start === end) continue;

        // Neighbor ranges depend only on (cy,cx), not on which particle in
        // this cell we're at — looked up once per cell instead of once
        // per particle in it (previously end-start times).
        neighCount = 0;
        for (oi=0; oi<4; oi++){
          ny = cy+HALF_STENCIL[oi][1]; if (ny<0||ny>=rows) continue;
          nx = cx+HALF_STENCIL[oi][0]; if (nx<0||nx>=cols) continue;
          const nId = ny*cols+nx;
          neighRange[neighCount*2] = cellStart[nId];
          neighRange[neighCount*2+1] = cellStart[nId+1];
          neighCount++;
        }

        for (i=start; i<end; i++){
          // avoids recomputing kind[i]*count and re-reading px[i]/py[i] on
          // every candidate pair, and accumulates i's side of the force
          // in locals instead of a typed-array read-modify-write per pair
          ki = kind[i];
          si = ki*count;
          pxi = px[i]; pyi = py[i];
          fxi = 0; fyi = 0;

          // Same-cell pairs: forward-only within [start,end) (j>i), so
          // every unordered pair in this cell is visited exactly once —
          // no index-based dedup check needed like the old `j<=i`.
          for (j=i+1; j<end; j++){
            ddx = px[j]-pxi;
            ddy = py[j]-pyi;
            d2 = ddx*ddx+ddy*ddy;
            if (d2 > reach2 || d2 < 0.0001) continue;
            d = Math.sqrt(d2);
            invD = 1/d;

            if (d < col){
              rep = d*invCol - 1;
              fij = rep; fji = rep;
            } else if (d < mid){
              t = (d - col) * invMidSpan;
              tri = 1 - Math.abs(2*t - 1);
              fij = ruleNear[si+kind[j]] * tri;
              fji = ruleNear[kind[j]*count+ki] * tri;
            } else {
              t2 = (d - mid) * invFarSpan;
              tri2 = 1 - Math.abs(2*t2 - 1);
              fij = ruleFar[si+kind[j]] * tri2;
              fji = ruleFar[kind[j]*count+ki] * tri2;
            }
            // ddx*(f*invD) is the same unit vector scaling as (ddx/d)*f,
            // just one division instead of two (ux and uy no longer
            // computed separately).
            sij = fij*invD; sji = fji*invD;
            fxi += ddx*sij; fyi += ddy*sij;
            fx[j] -= ddx*sji; fy[j] -= ddy*sji;
          }

          // Cross-cell pairs: only the neighbor ranges looked up above for
          // this cell — each adjacent cell-pair is covered from exactly
          // one side (see HALF_STENCIL above), so again no `j<=i` dedup.
          for (oi=0; oi<neighCount; oi++){
            neighStart = neighRange[oi*2]; neighEnd = neighRange[oi*2+1];
            for (j=neighStart; j<neighEnd; j++){
              ddx = px[j]-pxi;
              ddy = py[j]-pyi;
              d2 = ddx*ddx+ddy*ddy;
              if (d2 > reach2 || d2 < 0.0001) continue;
              d = Math.sqrt(d2);
              invD = 1/d;

              if (d < col){
                rep = d*invCol - 1;
                fij = rep; fji = rep;
              } else if (d < mid){
                t = (d - col) * invMidSpan;
                tri = 1 - Math.abs(2*t - 1);
                fij = ruleNear[si+kind[j]] * tri;
                fji = ruleNear[kind[j]*count+ki] * tri;
              } else {
                t2 = (d - mid) * invFarSpan;
                tri2 = 1 - Math.abs(2*t2 - 1);
                fij = ruleFar[si+kind[j]] * tri2;
                fji = ruleFar[kind[j]*count+ki] * tri2;
              }
              sij = fij*invD; sji = fji*invD;
              fxi += ddx*sij; fyi += ddy*sij;
              fx[j] -= ddx*sji; fy[j] -= ddy*sji;
            }
          }

          fx[i] += fxi; fy[i] += fyi;
        }
      }
    }

    // pointer stir (tangential swirl)
    if (pointer.active){
      const stirR = stirRadius();
      const stirAccel = new Float32Array(count);
      for (let g=0; g<count; g++) stirAccel[g] = state.stirStrength/rules.mass[g];
      for (let i2=0;i2<n;i2++){
        const ddx2 = px[i2]-pointer.x, ddy2 = py[i2]-pointer.y;
        const d2b = ddx2*ddx2+ddy2*ddy2;
        if (d2b < stirR*stirR && d2b > 1){
          const db = Math.sqrt(d2b);
          const falloff = 1 - db/stirR;
          const invDb = 1/db;
          const ux2 = ddx2*invDb, uy2 = ddy2*invDb;
          const sAcc = stirAccel[kind[i2]] * falloff;
          vx[i2] += (-uy2) * sAcc;
          vy[i2] += ( ux2) * sAcc;
        }
      }
    }

    for (let k=0;k<n;k++){
      vx[k] = (vx[k] + fx[k]*accel[kind[k]]) * mom;
      vy[k] = (vy[k] + fy[k]*accel[kind[k]]) * mom;
      const nx2 = px[k]+vx[k], ny2 = py[k]+vy[k];

      if (nx2 < WALL_MARGIN){ vx[k] += (WALL_MARGIN-nx2)*WALL_FORCE*0.1; if (vx[k] < 0) vx[k] *= (1-WALL_DAMP); }
      if (nx2 > worldW-WALL_MARGIN){ vx[k] -= (nx2-(worldW-WALL_MARGIN))*WALL_FORCE*0.1; if (vx[k] > 0) vx[k] *= (1-WALL_DAMP); }
      if (ny2 < WALL_MARGIN){ vy[k] += (WALL_MARGIN-ny2)*WALL_FORCE*0.1; if (vy[k] < 0) vy[k] *= (1-WALL_DAMP); }
      if (ny2 > worldH-WALL_MARGIN){ vy[k] -= (ny2-(worldH-WALL_MARGIN))*WALL_FORCE*0.1; if (vy[k] > 0) vy[k] *= (1-WALL_DAMP); }

      px[k] = Math.min(worldW-2, Math.max(2, px[k]+vx[k]));
      py[k] = Math.min(worldH-2, Math.max(2, py[k]+vy[k]));

      // inelastic contact: a particle pinned at the literal edge can't keep
      // accumulating velocity into the glass frame after frame
      if (px[k] <= 2 && vx[k] < 0) vx[k] = 0;
      if (px[k] >= worldW-2 && vx[k] > 0) vx[k] = 0;
      if (py[k] <= 2 && vy[k] < 0) vy[k] = 0;
      if (py[k] >= worldH-2 && vy[k] > 0) vy[k] = 0;
    }
  }

  function applyCameraTransform(){
    const s = view.dpr*camera.zoom;
    ctx.setTransform(s,0,0,s, view.dpr*(view.w/2 - camera.cx*camera.zoom), view.dpr*(view.h/2 - camera.cy*camera.zoom));
  }

  function draw(frame){
    // trail wash happens in plain viewport space so it always covers the
    // full canvas regardless of camera pan/zoom
    ctx.setTransform(view.dpr,0,0,view.dpr,0,0);
    ctx.fillStyle = `rgba(${frame.bg[0]},${frame.bg[1]},${frame.bg[2]},${1 - frame.trailAlpha})`;
    ctx.fillRect(0,0,view.w,view.h);

    applyCameraTransform();

    // One path + one fill per color instead of per particle: fill() is the
    // expensive call, and grouping by color (there are only PALETTE.length
    // of them, independent of groupCount/kind[i]%len wraparound) turns n
    // fills into a handful. moveTo before each arc breaks the subpath so
    // canvas doesn't draw a connecting line between consecutive dots.
    const R = 1.6;
    for (let g=0; g<PALETTE.length; g++){
      ctx.fillStyle = PALETTE[g].hex;
      ctx.beginPath();
      for (let i=0;i<n;i++){
        if (kind[i] % PALETTE.length !== g) continue;
        ctx.moveTo(px[i]+R, py[i]);
        ctx.arc(px[i], py[i], R, 0, Math.PI*2);
      }
      ctx.fill();
    }

    if (pointer.active){
      ctx.beginPath();
      ctx.strokeStyle = 'rgba(140,140,140,0.35)';
      ctx.lineWidth = 1/camera.zoom;
      ctx.arc(pointer.x, pointer.y, stirRadius(), 0, Math.PI*2);
      ctx.stroke();
    }
  }

  function resize(){
    canvas.width = Math.round(view.w * view.dpr);
    canvas.height = Math.round(view.h * view.dpr);
    ctx.setTransform(view.dpr,0,0,view.dpr,0,0);
  }

  // The live arrays ping-pong every step, so copy at call time.
  function rescale(k){
    const hiX = world.w - 2, hiY = world.h - 2;
    for (let i = 0; i < n; i++){
      px[i] = Math.min(hiX, Math.max(2, px[i] * k));
      py[i] = Math.min(hiY, Math.max(2, py[i] * k));
    }
  }

  function readParticles(){
    const c = makeColony(n);
    c.px.set(px.subarray(0, n)); c.py.set(py.subarray(0, n));
    c.vx.set(vx.subarray(0, n)); c.vy.set(vy.subarray(0, n));
    c.kind.set(kind.subarray(0, n));
    return Promise.resolve(c);
  }

  return {
    name: 'cpu',
    load, setGrid, step, draw, resize, rescale,
    flush: () => Promise.resolve(),
    readParticles,
    destroy(){}
  };
}

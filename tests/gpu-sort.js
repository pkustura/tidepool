async page => {
  // GPU bin + scan + scatter: after one step, particlesB must be in cell order
  // (same clamped cell formula as the CPU engine), cellStart must be a valid
  // CSR index ending at n, and the sorted set must equal the input set.
  //   playwright-cli run-code --filename=tests/gpu-sort.js
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim && window.__sim.stepN);
  await page.evaluate(() => window.__sim.ready);   // wait for startup auto-size

  return await page.evaluate(async () => {
    const sim = window.__sim;
    sim.state.paused = true;
    if (!await sim.setEngine('webgpu')) return { pass: false, why: 'no webgpu' };
    const errors = [];
    sim.engine.device.addEventListener('uncapturederror', e => errors.push(e.error.message));
    const f32 = new Float32Array(1);
    const keyOf = (c, i) => [c.px[i], c.py[i], c.vx[i], c.vy[i], c.kind[i]]
      .map((v, k) => k < 4 ? (f32[0] = v, new Uint32Array(f32.buffer)[0]) : v).join(',');
    const multiset = c => { const a = []; for (let i = 0; i < c.n; i++) a.push(keyOf(c, i)); return a.sort(); };

    const defs = [
      { n: 1001 },
      { n: 5000, spaceSize: 6000, reach: 15 },
      { n: 5000, spaceSize: 20000, reach: 15 },
      { n: 200000 },
    ];
    const defaults = { spaceSize: sim.state.spaceSize, reach: sim.state.reach };
    const cases = [];
    let ok = true;
    for (const d of defs){
      sim.state.population = d.n;
      sim.state.spaceSize = d.spaceSize ?? defaults.spaceSize;
      sim.state.reach = d.reach ?? defaults.reach;
      sim.applyDynamics();
      sim.newColony();
      const n = d.n;
      const before = await sim.particles();
      sim.stepN(1);
      const { cellStart, sorted } = await sim.grid();
      // CPU reference formula (js/cpu-engine.js cellIndex): double math, |0, clamp.
      // Tolerance: the GPU computes x*invCellSize in f32, so it may differ from the
      // CPU by exactly one cell on an axis whose CPU quotient is within 1e-5 of an
      // integer. Any other mismatch fails.
      const { cellSize, cols, rows } = sim.gridDims();
      const numCells = cols * rows;
      const inv = 1 / cellSize;
      const axis = (v, max) => Math.min(max - 1, Math.max(0, (v * inv) | 0));
      const nearInt = v => Math.abs(v * inv - Math.round(v * inv)) <= 1e-5;
      let good = cellStart.length === numCells + 1 && cellStart[numCells] === n && cellStart[0] === 0
        && sorted.n === n;
      let bad = 0, boundary = 0;
      if (good){
        for (let c = 0; c < numCells; c++){
          if (cellStart[c + 1] < cellStart[c]) { good = false; break; }
          const gx = c % cols, gy = (c / cols) | 0;
          for (let i = cellStart[c]; i < cellStart[c + 1]; i++){
            const x = sorted.px[i], y = sorted.py[i];
            const dx = gx - axis(x, cols), dy = gy - axis(y, rows);
            if (dx === 0 && dy === 0) continue;
            const okX = dx === 0 || (Math.abs(dx) === 1 && nearInt(x));
            const okY = dy === 0 || (Math.abs(dy) === 1 && nearInt(y));
            if (okX && okY) boundary++; else bad++;
          }
        }
      }
      const a = multiset(before), b = multiset(sorted);
      const same = a.length === b.length && a.every((v, i) => v === b[i]);
      good = good && bad === 0 && same;
      cases.push({ n, numCells, bad, boundary, same, pass: good });
      ok = ok && good;
    }
    ok = ok && errors.length === 0;
    return { pass: ok, cases, errors };
  });
}

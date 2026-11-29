async page => {
  // GPU bin + scan + scatter: after one step, particlesB must be in cell order
  // (same clamped cell formula as the CPU engine), cellStart must be a valid
  // CSR index ending at n, and the sorted set must equal the input set.
  //   playwright-cli run-code --filename=tests/gpu-sort.js
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim && window.__sim.stepN);

  return await page.evaluate(async () => {
    const sim = window.__sim;
    sim.state.paused = true;
    if (!await sim.setEngine('webgpu')) return { pass: false, why: 'no webgpu' };
    const errors = [];
    sim.engine.device.addEventListener('uncapturederror', e => errors.push(e.error.message));
    const f32 = new Float32Array(1);
    const fr = v => { f32[0] = v; return f32[0]; };
    const keyOf = (c, i) => [c.px[i], c.py[i], c.vx[i], c.vy[i], c.kind[i]]
      .map((v, k) => k < 4 ? (f32[0] = v, new Uint32Array(f32.buffer)[0]) : v).join(',');
    const multiset = c => { const a = []; for (let i = 0; i < c.n; i++) a.push(keyOf(c, i)); return a.sort(); };

    const defs = [
      { n: 1001 },
      { n: 5000, spaceSize: 6000, reach: 15 },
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
      const cellSize = Math.max(20, sim.state.reach);
      const cols = Math.max(1, Math.ceil(sim.state.spaceSize / cellSize));
      const rows = cols;
      const numCells = cols * rows;
      const inv = fr(1 / cellSize);
      const cellIndex = (x, y) => {
        const cx = Math.min(cols - 1, Math.max(0, Math.floor(fr(x * inv))));
        const cy = Math.min(rows - 1, Math.max(0, Math.floor(fr(y * inv))));
        return cy * cols + cx;
      };
      let good = cellStart.length === numCells + 1 && cellStart[numCells] === n && cellStart[0] === 0
        && sorted.n === n;
      let bad = 0;
      if (good){
        for (let c = 0; c < numCells; c++){
          if (cellStart[c + 1] < cellStart[c]) { good = false; break; }
          for (let i = cellStart[c]; i < cellStart[c + 1]; i++)
            if (cellIndex(sorted.px[i], sorted.py[i]) !== c) bad++;
        }
      }
      const a = multiset(before), b = multiset(sorted);
      const same = a.length === b.length && a.every((v, i) => v === b[i]);
      good = good && bad === 0 && same;
      cases.push({ n, numCells, bad, same, pass: good });
      ok = ok && good;
    }
    ok = ok && errors.length === 0;
    return { pass: ok, cases, errors };
  });
}

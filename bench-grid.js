async page => {
  // Cost-model measurements for the device caps (js/calibrate.js): step time
  // against population, space and reach on each engine, on a freshly seeded
  // colony and again once it has settled, with the number of candidates the
  // 3x3 scan really visits (counted from the positions) beside each timing.
  // docs/superpowers/specs/2026-12-01-device-caps-design.md has the fit.
  //   playwright-cli --raw run-code --filename=bench-grid.js
  const SETTLE = 300, PASSES = 3;
  const CONFIGS = { cpu: [], webgpu: [] };
  const D = 0.003125;
  const at = (n, mult) => Math.min(20000, Math.max(600, Math.round(Math.sqrt(n / (D * mult)) / 200) * 200));
  for (const n of [2000, 10000, 20000, 50000])
    for (const mult of [0.5, 1, 4])
      for (const reach of [15, 35, 80, 150]) CONFIGS.cpu.push({ n, space: at(n, mult), reach });
  for (const n of [5000, 20000, 100000, 300000, 1000000])
    for (const mult of [0.5, 1, 4])
      for (const reach of [15, 35, 80, 150]) CONFIGS.webgpu.push({ n, space: at(n, mult), reach });
  const edges = [{ n: 200, space: 20000, reach: 15 }, { n: 200, space: 600, reach: 35 }, { n: 50000, space: 20000, reach: 35 }];
  CONFIGS.webgpu.push(...edges);
  CONFIGS.cpu.push(...edges);

  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim && window.__sim.engine);
  await page.evaluate(() => window.__sim.ready);
  const rows = [];
  // Shuffled, both engines mixed, several passes: a slow spell on a busy
  // machine then hits scattered rows once instead of a whole region.
  const queue = [];
  for (const engine of ['webgpu', 'cpu']) for (const c of CONFIGS[engine]) queue.push({ engine, c });
  let h = 12345;
  for (let pass = 0; pass < PASSES; pass++){
   for (let i = queue.length - 1; i > 0; i--){
    h = (Math.imul(h, 1103515245) + 12345) & 0x7fffffff;
    const j = h % (i + 1);
    [queue[i], queue[j]] = [queue[j], queue[i]];
   }
   for (const { engine, c } of queue){
    const cell = Math.max(20, c.reach, Math.ceil(c.space / 512));
    const pairs = c.n * c.n / (c.space * c.space) * 1.5625 * 9 * cell * cell;
    if (pairs > (engine === 'cpu' ? 3e8 : 1.5e9)) continue;   // too slow to be worth timing
    {
      const seed = 1;
      rows.push(...await page.evaluate(async ({ c, engine, seed, settle, pairs }) => {
        const sim = window.__sim;
        let a = seed * 0x9E3779B9 | 0;
        const rand = () => {
          a = (a + 0x6D2B79F5) | 0;
          let t = Math.imul(a ^ (a >>> 15), 1 | a);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        sim.state.paused = true;
        if (sim.engine.name !== engine) await sim.setEngine(engine);
        Object.assign(sim.state, { groupCount: 5, reach: c.reach, momentum: 0.75, spaceSize: c.space, population: c.n });
        sim.applyDynamics();
        const orig = Math.random;
        Math.random = rand;
        try { sim.newColony(); } finally { Math.random = orig; }
        const count = async () => {
          const p = await sim.particles(), g = sim.gridDims();
          const k = new Float64Array(g.cols * g.rows);
          for (let i = 0; i < p.n; i++){
            const x = Math.min(g.cols - 1, Math.floor(p.px[i] / g.cellSize));
            const y = Math.min(g.rows - 1, Math.floor(p.py[i] / g.cellSize));
            k[y * g.cols + x]++;
          }
          let s = 0;
          for (let y = 0; y < g.rows; y++) for (let x = 0; x < g.cols; x++){
            const m = k[y * g.cols + x];
            if (!m) continue;
            let t = 0;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++){
              const nx = x + dx, ny = y + dy;
              if (nx >= 0 && ny >= 0 && nx < g.cols && ny < g.rows) t += k[ny * g.cols + nx];
            }
            s += m * t;
          }
          return { cand: s, cells: g.cols * g.rows, cell: g.cellSize };
        };
        // Three batches: the frame loop still draws in between, so keep
        // both the best and the median.
        const time = async (steps) => {
          const ms = [];
          for (let r = 0; r < 3; r++){
            await sim.engine.flush();
            const t0 = performance.now();
            sim.stepN(steps);
            await sim.engine.flush();
            ms.push((performance.now() - t0) / steps);
          }
          ms.sort((x, y) => x - y);
          return { ms: +ms[0].toFixed(4), med: +ms[1].toFixed(4) };
        };
        const steps = pairs > 2e8 ? 2 : pairs > 2e7 ? 4 : 10;
        const go = async (phase) => {
          const k = await count();
          return { engine, phase, seed, ...c, ...k, ...(await time(steps)) };
        };
        sim.stepN(3);
        const out = [await go('fresh')];
        // Settle in slices, giving up on colonies too slow to settle.
        const t0 = performance.now();
        let done = 3 + 3 * steps;
        while (done < settle && performance.now() - t0 < 6000){ sim.stepN(steps); await sim.engine.flush(); done += steps; }
        out.push({ ...(await go('settled')), done });
        return out;
      }, { c, engine, seed, settle: SETTLE, pairs }));
    }
   }
  }
  const env = await page.evaluate(async () => {
    const a = navigator.gpu && await navigator.gpu.requestAdapter();
    return { ua: navigator.userAgent, gpu: a && a.info ? { vendor: a.info.vendor, architecture: a.info.architecture } : null };
  });
  return { ...env, rows };
}

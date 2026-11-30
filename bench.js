async page => {
  // Seeded per-engine step benchmark. Pauses the frame loop so only stepN
  // advances. GPU work is timed by stepN(240) followed by await flush()
  // (submit + onSubmittedWorkDone), so queued GPU time is included.
  const SEED = 0xC0FFEE;
  const STEPS = 240;
  const CONFIGS = [
    { engine: 'cpu', n: 50000, space: 1600 },
    { engine: 'webgpu', n: 50000, space: 1600 },
    { engine: 'webgpu', n: 200000, space: 1600 },
    { engine: 'webgpu', n: 1000000, space: 6000 }
  ];
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim && window.__sim.engine);
  await page.evaluate(() => window.__sim.ready);   // wait for startup auto-size
  const results = [];
  for (const c of CONFIGS){
    const row = await page.evaluate(async ({ c, seed, steps }) => {
      function mulberry32(a){
        return function(){
          a |= 0; a = (a + 0x6D2B79F5) | 0;
          let t = Math.imul(a ^ (a >>> 15), 1 | a);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      }
      const sim = window.__sim;
      sim.state.paused = true;
      Object.assign(sim.state, { groupCount: 5, reach: 35, momentum: 0.75, spaceSize: c.space, timeScale: 1 });
      sim.applyDynamics();
      const ok = await sim.setEngine(c.engine);
      if (!ok || sim.engine.name !== c.engine) return { engine: c.engine, n: c.n, error: 'engine unavailable' };
      sim.state.population = c.n;
      const orig = Math.random;
      Math.random = mulberry32(seed);
      try { sim.newColony(); } finally { Math.random = orig; }
      sim.stepN(10);
      await sim.engine.flush();
      const t0 = performance.now();
      sim.stepN(steps);
      await sim.engine.flush();
      const ms = performance.now() - t0;
      return { engine: c.engine, n: sim.state.population, avgStepMs: +(ms / steps).toFixed(3) };
    }, { c, seed: SEED, steps: STEPS });
    results.push(row);
  }
  return results;
}

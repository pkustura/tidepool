async page => {
  // How much a colony's own rules change its step time, at fixed population,
  // space and reach: neutral rules (all affinities 0, all masses 1: what the
  // device probe uses) against random ones of both regimes and every group
  // count, early and after settling. Configurations are interleaved and the
  // neutral baseline is re-timed between rule sets.
  //   playwright-cli --raw run-code --filename=bench-rules.js
  const CONFIGS = [
    { engine: 'cpu', n: 20000, space: 2600, reach: 35 }, { engine: 'cpu', n: 15000, space: 2600, reach: 80 },
    { engine: 'webgpu', n: 300000, space: 4800, reach: 35 }, { engine: 'webgpu', n: 300000, space: 9800, reach: 80 }
  ];
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim && window.__sim.engine);
  await page.evaluate(() => window.__sim.ready);
  const rows = [];
  for (let set = 0; set < 12; set++) for (const c of CONFIGS){
    rows.push(await page.evaluate(async ({ c, set }) => {
      const sim = window.__sim;
      let a = (set + 1) * 0x9E3779B9 | 0;
      const rand = () => {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const orig = Math.random;
      const groups = set % 6 + 1, mode = set < 6 ? 'random' : 'bonded';
      sim.state.paused = true;
      if (sim.engine.name !== c.engine) await sim.setEngine(c.engine);
      Object.assign(sim.state, { groupCount: groups, ruleMode: mode, reach: c.reach, momentum: 0.75, spaceSize: c.space, population: c.n });
      sim.applyDynamics();
      const fresh = (neutral) => {
        Math.random = rand;
        try { sim.newColony(); } finally { Math.random = orig; }
        if (neutral){ sim.rules.near.fill(0); sim.rules.far.fill(0); sim.rules.mass.fill(1); }
      };
      const time = async () => {
        let best = Infinity;
        for (let r = 0; r < 3; r++){
          await sim.engine.flush();
          const t0 = performance.now();
          sim.stepN(5);
          await sim.engine.flush();
          best = Math.min(best, (performance.now() - t0) / 5);
        }
        return +best.toFixed(3);
      };
      const run = async (n) => { for (let i = 0; i < n; i += 10){ sim.stepN(10); await sim.engine.flush(); } };
      fresh(true); sim.stepN(3);
      const neutral = await time();
      fresh(false); sim.stepN(3);
      const early = await time();
      await run(300);
      const at300 = await time();
      await run(500);
      const at800 = await time();
      return { ...c, groups, mode, neutral, early, at300, at800 };
    }, { c, set }));
  }
  return rows;
}

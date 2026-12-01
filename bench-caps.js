async page => {
  // Do the caps hold? Lets the app probe this device as it does at startup,
  // then times colonies sitting right at the resulting caps (largest allowed
  // population at several densities and reaches): neutral rules (what the
  // model predicts) and real rules, fresh and after 300 steps.
  //   playwright-cli --raw run-code --filename=bench-caps.js
  const SHAPES = [[1, 35], [1, 80], [1, 150], [4, 35], [4, 80], [0.5, 35], [0.5, 150], [1, 15]];
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim && window.__sim.engine);
  await page.evaluate(() => window.__sim.ready);
  const rows = [], probes = [];
  for (const engine of ['webgpu', 'cpu']){
    probes.push(await page.evaluate(async (engine) => {
      const sim = window.__sim, out = [];
      await sim.setEngine(engine);
      sim.state.reach = 35;
      for (let i = 0; i < 5; i++){ await sim.autoSize({ force: true }); out.push({ ...sim.cost(), wallMs: Math.round(sim.probeMs) }); }
      sim.state.paused = true;
      return { engine, out };
    }, engine));
    for (const [mult, reach] of SHAPES) rows.push(await page.evaluate(async ({ engine, mult, reach }) => {
      const c = await import('/js/calibrate.js');
      const sim = window.__sim, cost = sim.cost();
      // Largest colony at this density and reach that fits: fit an oversized one.
      const n0 = engine === 'cpu' ? 50000 : 1000000;
      const s0 = Math.min(20000, Math.max(600, Math.round(Math.sqrt(n0 / (0.003125 * mult)) / 200) * 200));
      const d = c.fitToCaps(engine, cost, { population: n0, spaceSize: s0, reach });
      d.population = c.capsFor(engine, cost, d).populationMax;
      const groups = sim.state.groupCount;
      Object.assign(sim.state, d, { momentum: 0.75, groupCount: 5 });
      sim.applyDynamics();
      const time = async () => {
        const ms = [];
        for (let r = 0; r < 5; r++){
          await sim.engine.flush();
          const t0 = performance.now();
          sim.stepN(3);
          await sim.engine.flush();
          ms.push((performance.now() - t0) / 3);
        }
        return +ms.sort((a, b) => a - b)[2].toFixed(2);
      };
      const out = { engine, ...d, predicted: +c.predictMs(cost, d).toFixed(2), fresh: [], settled: [] };
      sim.newColony();
      sim.rules.near.fill(0); sim.rules.far.fill(0);
      sim.stepN(3);
      out.neutral = await time();
      for (let k = 0; k < 3; k++){
        sim.newColony(); sim.stepN(3);
        out.fresh.push(await time());
        for (let i = 0; i < 300; i += 6){ sim.stepN(6); await sim.engine.flush(); }
        out.settled.push(await time());
      }
      return out;
    }, { engine, mult, reach }));
  }
  return { probes, rows };
}

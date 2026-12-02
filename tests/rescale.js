async page => {
  // Changing the space rescales the colony into the new tank, so shrinking it
  // never leaves particles outside the walls (they used to be flung across
  // and pile up on the far walls). Both engines; a colony loaded before the
  // rescale lands is kept.
  //   playwright-cli run-code --filename=tests/rescale.js
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim);
  await page.evaluate(() => window.__sim.ready);
  const out = await page.evaluate(async () => {
    const sim = window.__sim;
    const checks = {}, detail = {};
    for (const name of ['webgpu', 'cpu']){
      if (!await sim.setEngine(name)) { detail[name] = 'unavailable'; continue; }
      sim.state.paused = true;
      sim.state.population = 5000;
      sim.state.spaceSize = 4000;
      await sim.applyDynamics();
      sim.newColony();
      sim.stepN(20);
      const before = await sim.particles();

      // Shrink to half: every particle lands at half its old position.
      sim.state.spaceSize = 2000;
      await sim.applyDynamics();
      const shrunk = await sim.particles();
      let maxErr = 0, inside = true;
      for (let i = 0; i < shrunk.n; i++){
        maxErr = Math.max(maxErr, Math.abs(shrunk.px[i] - before.px[i] * 0.5), Math.abs(shrunk.py[i] - before.py[i] * 0.5));
        if (shrunk.px[i] < 2 || shrunk.px[i] > 1998 || shrunk.py[i] < 2 || shrunk.py[i] > 1998) inside = false;
      }
      checks[name + '_shrink'] = shrunk.n === before.n && maxErr < 0.01 && inside;

      // After running, nothing is piled against a wall.
      sim.stepN(30);
      const ran = await sim.particles();
      let onWall = 0;
      for (let i = 0; i < ran.n; i++){
        if (ran.px[i] <= 3 || ran.px[i] >= 1997 || ran.py[i] <= 3 || ran.py[i] >= 1997) onWall++;
      }
      checks[name + '_noPileUp'] = onWall / ran.n < 0.01;

      // Grow back: spread out to fill the bigger tank.
      sim.state.spaceSize = 4000;
      await sim.applyDynamics();
      const grown = await sim.particles();
      let maxX = 0;
      for (let i = 0; i < grown.n; i++) maxX = Math.max(maxX, grown.px[i]);
      checks[name + '_grow'] = maxX > 3000;

      // A new colony loaded while a rescale is in flight is not rescaled again.
      sim.state.spaceSize = 2000;
      const pending = sim.applyDynamics();
      sim.newColony();
      await pending;
      const fresh = await sim.particles();
      let freshMax = 0;
      for (let i = 0; i < fresh.n; i++) freshMax = Math.max(freshMax, fresh.px[i]);
      checks[name + '_staleDropped'] = freshMax > 1500 && freshMax < 1800;   // seeded in 10-90% of 2000

      // Same frame, no readback: the rescale is done by the time
      // applyDynamics returns (no awaiting), so the next draw shows the new
      // layout at the new zoom instead of flickering through the old one.
      const pre = await sim.particles();
      let reads = 0;
      const eng = sim.engine, origRead = eng.readParticles;
      eng.readParticles = () => { reads++; return origRead(); };
      sim.state.spaceSize = 3000;
      sim.applyDynamics();
      eng.readParticles = origRead;
      const now = await sim.particles();
      let syncErr = 0;
      for (let i = 0; i < now.n; i++) syncErr = Math.max(syncErr, Math.abs(now.px[i] - Math.min(2998, Math.max(2, pre.px[i] * 1.5))));
      checks[name + '_sameFrame'] = reads === 0 && syncErr < 0.01;
      detail[name] = { maxErr, onWall, maxX, freshMax, reads, syncErr };
    }
    return { checks, detail };
  });
  const pass = Object.keys(out.checks).length > 0 && Object.values(out.checks).every(Boolean);
  return { pass, ...out };
}

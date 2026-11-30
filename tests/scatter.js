async page => {
  // Scatter's async reload must not clobber a newer colony or engine.
  // Run with: playwright-cli run-code --filename=tests/scatter.js
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim && window.__sim.setEngine);
  await page.evaluate(() => window.__sim.ready);   // wait for startup auto-size
  const out = await page.evaluate(async () => {
    const sim = window.__sim;
    const checks = {};
    if (!await sim.setEngine('webgpu')) return { pass: false, why: 'no webgpu' };
    sim.state.paused = true;
    const consistent = async () => {
      const c = await sim.particles();
      let maxKind = 0;
      for (let i = 0; i < c.n; i++) if (c.kind[i] > maxKind) maxKind = c.kind[i];
      return { n: c.n, maxKind, ok: c.n === sim.state.population && maxKind < sim.state.groupCount };
    };

    // A: Scatter at 400k on WebGPU, then switch to CPU before the read lands.
    sim.state.population = 400000;
    sim.newColony();
    await sim.engine.flush();
    const a = sim.scatter();
    await sim.setEngine('cpu');
    await a;
    const ra = await consistent();
    ra.eng = sim.engine.name;
    checks.switchEngine = ra.eng === 'cpu' && ra.ok;

    // B: Scatter with 6 groups, then New colony with 2 groups before it lands.
    await sim.setEngine('webgpu');
    sim.state.population = 20000;
    sim.state.groupCount = 6;
    sim.newColony();
    await sim.engine.flush();
    const b = sim.scatter();
    sim.state.groupCount = 2;
    sim.newColony();
    await b;
    const rb = await consistent();
    checks.newColony = rb.ok;

    // C: plain Scatter zeroes velocities, keeps kinds, moves particles (both engines).
    const plain = {};
    for (const name of ['webgpu', 'cpu']) {
      await sim.setEngine(name);
      sim.state.population = 5000;
      sim.state.groupCount = 5;
      sim.newColony();
      sim.stepN(5);
      const before = await sim.particles();
      await sim.scatter();
      const after = await sim.particles();
      let velZero = true, kindsSame = after.n === before.n, moved = false;
      for (let i = 0; i < after.n; i++) {
        if (after.vx[i] !== 0 || after.vy[i] !== 0) velZero = false;
        if (after.kind[i] !== before.kind[i]) kindsSame = false;
        if (after.px[i] !== before.px[i]) moved = true;
      }
      plain[name] = { velZero, kindsSame, moved };
      checks['plain_' + name] = velZero && kindsSame && moved;
    }
    return { checks, ra, rb, plain };
  });
  const pass = out.checks ? Object.values(out.checks).every(Boolean) : false;
  return { pass, ...out };
}

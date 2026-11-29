async page => {
  // Engine switch: default engine, switching to CPU with a large colony
  // (population clamp, fresh colony, rules kept) and back, plus the readout.
  // Run with: playwright-cli run-code --filename=tests/ui-switch.js
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim && window.__sim.camera);
  const out = await page.evaluate(async () => {
    const sim = window.__sim;
    const checks = {};
    checks.defaultWebgpu = sim.engine.name === 'webgpu';
    const snap = () => ({
      near: Array.from(sim.rules.near), far: Array.from(sim.rules.far),
      mass: Array.from(sim.rules.mass), weight: Array.from(sim.rules.weight)
    });
    sim.state.paused = true;
    sim.state.population = 200000;
    sim.newColony();
    await sim.engine.flush();
    const before = snap();
    const gpuCol = await sim.particles();
    checks.gpuN = gpuCol.n === 200000;
    const ok = await sim.setEngine('cpu');
    const after = snap();
    const cpuCol = await sim.particles();
    checks.toCpu = ok && sim.engine.name === 'cpu';
    checks.clamped = sim.state.population === 50000;
    checks.cpuN = cpuCol.n === 50000;
    checks.panelEngine = sim.state.engine === 'cpu';
    checks.rulesSame = JSON.stringify(before) === JSON.stringify(after);
    let differ = false;
    for (let i = 0; i < 100; i++) if (cpuCol.px[i] !== gpuCol.px[i]) differ = true;
    checks.positionsDiffer = differ;
    const ok2 = await sim.setEngine('webgpu');
    const col2 = await sim.particles();
    checks.backGpu = ok2 && sim.engine.name === 'webgpu' && sim.state.engine === 'webgpu';
    checks.backN = col2.n === sim.state.population;
    // let the frame loop run so the readout stats refresh
    sim.state.paused = false;
    await new Promise(r => setTimeout(r, 1200));
    const t = document.getElementById('frameStat').textContent;
    checks.frameStat = /^\d+(\.\d)? ms$/.test(t);
    checks.fpsStat = /^\d+$/.test(document.getElementById('fpsStat').textContent);
    return { checks, frame: t };
  });
  const pass = Object.values(out.checks).every(Boolean);
  return { pass, ...out };
}

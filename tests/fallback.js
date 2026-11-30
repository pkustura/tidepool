async page => {
  // Fallback: no WebGPU at all, and device loss after a normal start.
  // Run with: playwright-cli run-code --filename=tests/fallback.js
  const res = {};
  const probe = (p) => p.evaluate(() => ({
    engine: window.__sim.engine.name,
    selectDisabled: [...document.querySelectorAll('#controls select')].some(s => s.disabled),
    note: (document.getElementById('engineNote') || {}).textContent
  }));

  // Scenario 1: navigator.gpu hidden before the page runs.
  const p1 = await page.context().newPage();
  await p1.addInitScript(() => Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined }));
  await p1.goto('http://localhost:8934/index.html');
  await p1.waitForFunction(() => window.__sim && window.__sim.camera);
  await p1.evaluate(() => window.__sim.ready);   // wait for startup auto-size
  await p1.waitForFunction(() => (document.getElementById('engineNote') || {}).textContent);
  res.noGpu = await probe(p1);
  await p1.close();

  // Scenario 2: normal load, then the device is destroyed behind the engine's back.
  const p2 = await page.context().newPage();
  await p2.goto('http://localhost:8934/index.html');
  await p2.waitForFunction(() => window.__sim && window.__sim.camera);
  await p2.evaluate(() => window.__sim.ready);   // wait for startup auto-size
  await p2.waitForFunction(() => window.__sim.engine.name === 'webgpu');
  res.before = await p2.evaluate(() => window.__sim.engine.name);
  await p2.evaluate(() => window.__sim.loseGpu());
  await p2.waitForTimeout(500);
  res.lost = await probe(p2);
  res.lostStillRuns = await p2.evaluate(async () => { window.__sim.stepN(3); return (await window.__sim.particles()).n > 0; });
  await p2.close();

  const pass = res.noGpu.engine === 'cpu' && res.noGpu.selectDisabled && res.noGpu.note.startsWith('WebGPU unavailable')
    && res.before === 'webgpu'
    && res.lost.engine === 'cpu' && res.lost.selectDisabled && res.lost.note === 'WebGPU lost, using CPU' && res.lostStillRuns;
  return { pass, ...res };
}

async page => {
  // Auto-size must survive interference during its probe:
  //  A. the GPU device is lost mid-probe -> CPU engine, fallback size within
  //     the CPU cap, and the cached WebGPU measurement is not overwritten;
  //  B. the user switches to CPU mid-probe -> same guarantees;
  //  C. two overlapping runs (double-clicked Fit to device) don't leave the
  //     sim paused, and a Pause pressed during a probe is respected after it.
  //   playwright-cli run-code --filename=tests/autosize-guards.js
  const url = 'http://localhost:8934/index.html';
  const KEY = 'tidepool-autosize-v1';
  const KNOWN = { webgpu: { probeN: 100000, msPerStep: 0.5 } };
  const fresh = async () => {
    await page.goto(url);
    await page.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [KEY, KNOWN]);
    await page.goto(url);
    await page.waitForFunction(() => window.__sim);
    await page.evaluate(() => window.__sim.ready);
  };
  const after = () => page.evaluate(async (k) => {
    const s = window.__sim;
    return {
      engine: s.engine.name, population: s.state.population, n: (await s.particles()).n,
      source: s.autoSizeSource, paused: s.state.paused,
      cachedGpuMs: (JSON.parse(localStorage.getItem(k)) || {}).webgpu?.msPerStep
    };
  }, KEY);

  await fresh();
  await page.evaluate(async () => {
    const s = window.__sim;
    const run = s.autoSize({ force: true });
    s.loseGpu();
    try { await run; } catch {}
    await new Promise(r => setTimeout(r, 500));
  });
  const lost = await after();

  await fresh();
  await page.evaluate(async () => {
    const s = window.__sim;
    const run = s.autoSize({ force: true });
    await s.setEngine('cpu');
    try { await run; } catch {}
  });
  const switched = await after();

  await fresh();
  await page.evaluate(async () => {
    const s = window.__sim;
    await Promise.all([s.autoSize({ force: true }), s.autoSize({ force: true })]);
  });
  const overlapped = await after();
  await page.evaluate(async () => {
    const s = window.__sim;
    const run = s.autoSize({ force: true });
    s.state.paused = true;                 // the user presses Pause mid-probe
    await run;
  });
  const pausedDuring = await after();
  await page.evaluate((k) => localStorage.removeItem(k), KEY);

  const checks = {
    lostOnCpu: lost.engine === 'cpu' && lost.population <= 50000 && lost.n <= 50000,
    lostCacheKept: lost.cachedGpuMs === 0.5,
    switchedOnCpu: switched.engine === 'cpu' && switched.population <= 50000 && switched.n <= 50000,
    switchedCacheKept: switched.cachedGpuMs === 0.5,
    overlapNotPaused: overlapped.paused === false && overlapped.n === overlapped.population,
    userPauseKept: pausedDuring.paused === true
  };
  return { pass: Object.values(checks).every(Boolean), checks, lost, switched, overlapped, pausedDuring };
}

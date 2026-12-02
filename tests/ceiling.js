async page => {
  // On WebGPU the profiler's caps decide the population, up to 4,000,000,
  // in tanks up to 40,000. A strong measured cost is planted in the cache so
  // the result doesn't depend on the machine running the test.
  //   playwright-cli run-code --filename=tests/ceiling.js
  const url = 'http://localhost:8934/index.html';
  const KEY = 'tidepool-autosize-v2';
  const STRONG = { webgpu: { perParticle: 1e-6, perCandidate: 1.5e-8 } };
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(url);
  await page.evaluate(() => window.__sim.ready);
  await page.evaluate(([k, v]) => { localStorage.clear(); localStorage.setItem(k, v); }, [KEY, JSON.stringify(STRONG)]);
  await page.goto('about:blank');
  await page.goto(url);
  await page.waitForFunction(() => window.__sim);
  await page.evaluate(() => window.__sim.ready);
  if (await page.evaluate(() => window.__sim.engine.name) !== 'webgpu') return { pass: false, why: 'no webgpu' };
  await page.evaluate(() => {
    window.__sim.state.paused = true;
    if (!document.body.classList.contains('settings-open')) document.getElementById('btnSettings').click();
  });
  const row = (label) => page.locator('#controls .tp-lblv', { has: page.locator('.tp-lblv_l', { hasText: new RegExp(`^${label}(How|Size|$)`) }) });
  const type = async (label, value) => {
    const input = row(label).locator('input');
    await input.fill(String(value));
    await input.press('Enter');
    await page.waitForTimeout(100);
    return Number((await input.inputValue()).replace(/,/g, ''));
  };

  const checks = {}, detail = {};
  await type('Reach', 15);
  const space = detail.space = await type('Space', 99999);
  checks.spaceSliderMax = space === 40000;
  const capped = detail.caps = await page.evaluate(() => window.__sim.caps());
  checks.capPastOneMillion = capped.populationMax > 1000000 && capped.populationMax <= 4000000;

  const pop = detail.population = await type('Population', 4000000);
  const run = detail.run = await page.evaluate(async () => {
    const s = window.__sim;
    s.stepN(3);
    await s.engine.flush();
    const c = await s.particles();
    let inside = true;
    for (let i = 0; i < c.n; i++){
      const x = c.px[i], y = c.py[i];
      if (!(x >= 0 && x <= s.state.spaceSize && y >= 0 && y <= s.state.spaceSize)) { inside = false; break; }
    }
    return { n: c.n, population: s.state.population, inside };
  });
  checks.bigColonyRuns = pop === capped.populationMax && run.n === pop && run.population === pop && run.inside;

  const codec = detail.codec = await page.evaluate(async () => {
    const v = new URL(document.querySelector('script[src*="main.js"]').src).searchParams.get('v');
    const { encodeRecipe, decodeRecipe } = await import('/js/share.js?v=' + v);
    const base = { specimenNo: 1, ruleMode: 'bonded', groupCount: 2, near: Float32Array.of(0.1, -0.2, 0.3, 0),
      far: Float32Array.of(0, 0.5, -0.5, 0.2), mass: Float32Array.of(1, 1.5), weight: Float32Array.of(1, 2),
      population: 4000000, spaceSize: 40000, reach: 40, momentum: Math.fround(0.8) };
    const ok = (r) => decodeRecipe(encodeRecipe(r)) !== null;
    return { atLimits: ok(base), overPop: ok({ ...base, population: 4000001 }), overSpace: ok({ ...base, spaceSize: 40200 }) };
  });
  checks.linkLimits = codec.atLimits && !codec.overPop && !codec.overSpace;

  await page.evaluate(() => localStorage.clear());
  return { pass: Object.values(checks).every(Boolean), checks, detail };
}

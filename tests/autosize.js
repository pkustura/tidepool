async page => {
  // Startup auto-size: a fresh visit probes the device and picks a colony at
  // the target density; later visits reuse the cached measurement (with the
  // screen cap recomputed for the current viewport); "Fit to device" probes
  // again; an unusable cached measurement is measured again.
  //   playwright-cli run-code --filename=tests/autosize.js
  const url = 'http://localhost:8934/index.html';
  const KEY = 'tidepool-autosize-v2';
  const DENSITY = 0.003125;

  const load = async () => {
    await page.goto(url);
    await page.waitForFunction(() => window.__sim);
    if (!(await page.evaluate(() => !!window.__sim.ready))) return null;
    await page.evaluate(() => window.__sim.ready);
    return snapshot();
  };
  const snapshot = () => page.evaluate(async () => {
    const s = window.__sim;
    const box = document.getElementById('canvasLayer').getBoundingClientRect();
    return {
      source: s.autoSizeSource, engine: s.engine.name,
      population: s.state.population, spaceSize: s.state.spaceSize,
      n: (await s.particles()).n, viewMin: Math.min(box.width, box.height)
    };
  });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(url);
  await page.evaluate(() => window.__sim.ready);   // or its startup probe would fill the cache again
  await page.evaluate((k) => { try { localStorage.removeItem(k); } catch {} }, KEY);

  const fresh = await load();
  if (!fresh) return { pass: false, why: '__sim.ready missing' };
  const reload = await load();


  await page.evaluate(() => { if (!document.body.classList.contains('settings-open')) document.getElementById('btnSettings').click(); });
  // Fit to device: rerun the probe.
  await page.locator('button', { hasText: 'Fit to device' }).click();
  await page.waitForFunction(() => window.__sim.autoSizeSource === 'probe', null, { timeout: 20000 });
  const fitted = await snapshot();

  // Phone-sized viewport: cache reused, screen cap recomputed.
  await page.setViewportSize({ width: 393, height: 659 });
  const phone = await load();

  // Unusable measurement in the cache: measure again.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ webgpu: { perParticle: 1e-6, perCandidate: 0 } })), KEY);
  const broken = await load();
  await page.evaluate((k) => { try { localStorage.removeItem(k); } catch {} }, KEY);

  const density = (r) => r.population / (r.spaceSize * r.spaceSize);
  const viewZoom = (r) => (r.viewMin - 40) / r.spaceSize;
  const checks = {
    freshProbed: fresh.source === 'probe' && fresh.engine === 'webgpu',
    freshInRange: fresh.population >= 20000 && fresh.population <= 1000000 && fresh.spaceSize >= 600 && fresh.spaceSize <= 20000,
    freshDensity: Math.abs(density(fresh) - DENSITY) / DENSITY < 0.05,
    freshLoaded: fresh.n === fresh.population,
    reloadCached: reload.source === 'cache' && reload.population === fresh.population && reload.spaceSize === fresh.spaceSize,
    fitProbed: fitted.source === 'probe' && fitted.n === fitted.population,
    phoneCached: phone.source === 'cache',
    phoneCapped: phone.population === 20000 || viewZoom(phone) >= 0.08 * 0.97,
    phoneLoaded: phone.n === phone.population,
    brokenReprobed: broken.source === 'probe' && broken.n === broken.population
  };
  return { pass: Object.values(checks).every(Boolean), checks, fresh, reload, fitted, phone, broken };
}

async page => {
  // The canvas pixel buffer must keep the shape of its CSS box when the
  // stage is resized, for both engines. Run with:
  //   playwright-cli run-code --filename=tests/canvas-size.js
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim && window.__sim.camera);
  await page.evaluate(() => window.__sim.ready);   // wait for startup auto-size
  const measure = () => page.evaluate(() => {
    // Active canvas: the visible one inside the layer (CPU now, WebGPU later).
    const cs = [...document.querySelectorAll('.stage canvas')];
    const c = cs.find(k => getComputedStyle(k).display !== 'none' && k.getBoundingClientRect().width > 0) || cs[0];
    const r = c.getBoundingClientRect();
    return (c.width / c.height) / (r.width / r.height);
  });
  const setBottom = (v) => page.evaluate((v) => { document.querySelector('.stage').style.bottom = v; }, v);
  const results = {};
  for (const name of ['cpu', 'webgpu']){
    const ok = await page.evaluate((n) => window.__sim.setEngine(n), name);
    if (!ok){ results[name] = { pass: false, why: 'setEngine failed' }; continue; }
    await page.waitForTimeout(300);
    const before = await measure();
    await setBottom('45%');
    await page.waitForTimeout(300);
    const shrunk = await measure();
    await setBottom('');
    await page.waitForTimeout(300);
    const restored = await measure();
    results[name] = { pass: [before, shrunk, restored].every(s => Math.abs(s - 1) < 0.01), before, shrunk, restored };
  }
  return { pass: Object.values(results).every(r => r.pass), ...results };
}

// WebGPU available with plain `playwright-cli open http://localhost:8934/index.html`.
async page => {
  // The GPU canvas must show particles, raise no WebGPU errors, and survive
  // viewport resizes. Run with:
  //   playwright-cli run-code --filename=tests/gpu-render.js
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim && window.__sim.setEngine);
  await page.evaluate(() => window.__sim.ready);   // wait for startup auto-size

  const frames = (n) => page.evaluate((n) => new Promise(res => {
    const tick = () => (--n <= 0 ? res() : requestAnimationFrame(tick));
    requestAnimationFrame(tick);
  }), n);

  const ok = await page.evaluate(async () => {
    window.__gpuErrors = [];
    const ok = await window.__sim.setEngine('webgpu');
    if (ok) window.__sim.engine.device.addEventListener('uncapturederror',
      e => window.__gpuErrors.push(String(e.error && e.error.message || e.error)));
    return ok;
  });
  if (!ok) return { pass: false, why: 'setEngine(webgpu) failed' };
  await frames(60);
  await page.setViewportSize({ width: 852, height: 393 });
  await frames(30);
  await page.setViewportSize({ width: 393, height: 659 });
  await frames(60);

  // Read the canvas inside a rAF callback, right after a frame was presented
  // (the canvas texture is only readable in the task that drew it).
  const out = await page.evaluate(() => new Promise(res => {
    const gpu = document.getElementById('poolGpu');
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const w = gpu.width, h = gpu.height;
      const c2 = document.createElement('canvas');
      c2.width = w; c2.height = h;
      const g = c2.getContext('2d', { willReadFrequently: true });
      g.drawImage(gpu, 0, 0);
      const d = g.getImageData(0, 0, w, h).data;
      const px = (x, y) => Array.from(d.slice((y * w + x) * 4, (y * w + x) * 4 + 4));
      const bg = px(1, 1);
      let colored = 0;
      for (let i = 0; i < d.length; i += 4){
        if (d[i+3] === 255 && d[i] + d[i+1] + d[i+2] > 30 &&
            Math.abs(d[i] - bg[0]) + Math.abs(d[i+1] - bg[1]) + Math.abs(d[i+2] - bg[2]) > 40) colored++;
      }
      res({ w, h, center: px(w >> 1, h >> 1), corner: bg, colored,
            box: gpu.getBoundingClientRect().width / gpu.getBoundingClientRect().height, errors: window.__gpuErrors });
    }));
  }));
  const shape = Math.abs((out.w / out.h) / out.box - 1) < 0.02;
  const pixelIsNotBlank = out.colored > 50 && out.corner[3] === 255;
  return { pass: out.errors.length === 0 && pixelIsNotBlank && shape, pixelIsNotBlank, shape, ...out };
}

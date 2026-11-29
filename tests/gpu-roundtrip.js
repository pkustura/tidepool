// WebGPU available with plain `playwright-cli open http://localhost:8934/index.html`
// (the default browser; no --browser=chrome needed).
async page => {
  // Colony -> GPU buffers -> readback must be bit-exact. Run with:
  //   playwright-cli run-code --filename=tests/gpu-roundtrip.js
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim && window.__sim.stepN);

  const out = await page.evaluate(async () => {
    function mulberry32(a){
      return function(){
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    const sim = window.__sim;
    sim.state.paused = true;
    const ok = await sim.setEngine('webgpu');
    if (!ok) return { pass: false, why: 'setEngine returned false' };

    const rnd = mulberry32(0xBEEF);
    const n = 1001;
    const c = { n, px: new Float32Array(n), py: new Float32Array(n),
      vx: new Float32Array(n), vy: new Float32Array(n), kind: new Uint8Array(n) };
    for (let i = 0; i < n; i++){
      c.px[i] = rnd() * 1600; c.py[i] = rnd() * 1600;
      c.vx[i] = (rnd() - 0.5) * 4; c.vy[i] = (rnd() - 0.5) * 4;
      c.kind[i] = Math.floor(rnd() * 6);
    }
    sim.engine.load(c);
    const r = await sim.engine.readParticles();
    const same = (a, b) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
    return { pass: r.n === c.n && ['px','py','vx','vy','kind'].every(k => same(r[k], c[k])), n: r.n, name: sim.engine.name };
  });
  return out;
}

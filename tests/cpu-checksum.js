async page => {
  // Deterministic CPU baseline: seeded colony, 200 steps, FNV-1a over the
  // raw bytes of px, py, vx, vy, then kind. Run with:
  //   playwright-cli run-code --filename=tests/cpu-checksum.js
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim && window.__sim.stepN);
  await page.evaluate(() => window.__sim.ready);   // wait for startup auto-size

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
    if (sim.setEngine) await sim.setEngine('cpu');
    Object.assign(sim.state, { groupCount: 5, population: 5000, reach: 35, spaceSize: 1600, momentum: 0.75, timeScale: 1 });
    sim.applyDynamics();

    const originalRandom = Math.random;
    Math.random = mulberry32(0xC0FFEE);
    sim.newColony();
    Math.random = originalRandom;

    sim.stepN(200);
    const colony = await sim.particles();

    let h = 0x811c9dc5;
    for (const arr of [colony.px, colony.py, colony.vx, colony.vy, colony.kind]) {
      const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
      for (let i = 0; i < bytes.length; i++) {
        h ^= bytes[i];
        h = Math.imul(h, 0x01000193);
      }
    }
    return { hash: (h >>> 0).toString(16).padStart(8, '0'), n: colony.n };
  });

  const expected = '37ca1076';
  return { pass: out.hash === expected, hash: out.hash, n: out.n };
}

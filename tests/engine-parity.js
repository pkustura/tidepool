async page => {
  // CPU vs WebGPU parity: from one snapshot of a moving colony, one step on each
  // engine (with a changed mass and an active stir) must agree within 1e-3
  // absolute on positions and velocities. GPU output is in cell order, so each
  // GPU particle is matched to the nearest CPU particle of the same kind.
  //   playwright-cli run-code --filename=tests/engine-parity.js
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim && window.__sim.stepN);
  await page.evaluate(() => window.__sim.ready);   // wait for startup auto-size

  return await page.evaluate(async () => {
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
    if (!await sim.setEngine('webgpu')) return { pass: false, why: 'no webgpu' };
    const errors = [];
    sim.engine.device.addEventListener('uncapturederror', e => errors.push(e.error.message));

    const cases = [];
    for (const groupCount of [5, 1]){
      await sim.setEngine('cpu');
      Object.assign(sim.state, { groupCount, population: 800, reach: 35, spaceSize: 1600, momentum: 0.75, timeScale: 1 });
      sim.applyDynamics();
      const originalRandom = Math.random;
      Math.random = mulberry32(0xBEEF + groupCount);
      sim.newColony();
      Math.random = originalRandom;
      sim.stepN(20);
      const S = await sim.particles();
      sim.rules.mass[0] *= 1.5;
      Object.assign(sim.pointer, { active: true, x: 800, y: 800 });

      sim.engine.load(S);
      sim.stepN(1);
      const cpu = await sim.particles();

      await sim.setEngine('webgpu');
      sim.engine.load(S);
      sim.stepN(1);
      const gpu = await sim.particles();

      const n = cpu.n;
      const taken = new Uint8Array(n);
      let oneToOne = gpu.n === n, maxPosErr = 0, maxVelErr = 0, moved = 0, stirred = 0;
      for (let i = 0; i < gpu.n && oneToOne; i++){
        let best = -1, bd = Infinity;
        for (let j = 0; j < n; j++){
          if (cpu.kind[j] !== gpu.kind[i]) continue;
          const dx = cpu.px[j] - gpu.px[i], dy = cpu.py[j] - gpu.py[i];
          const d = dx * dx + dy * dy;
          if (d < bd){ bd = d; best = j; }
        }
        if (best < 0 || taken[best]){ oneToOne = false; break; }
        taken[best] = 1;
        maxPosErr = Math.max(maxPosErr, Math.abs(cpu.px[best] - gpu.px[i]), Math.abs(cpu.py[best] - gpu.py[i]));
        maxVelErr = Math.max(maxVelErr, Math.abs(cpu.vx[best] - gpu.vx[i]), Math.abs(cpu.vy[best] - gpu.vy[i]));
      }
      for (let i = 0; i < n; i++){
        if (Math.hypot(cpu.px[i] - S.px[i], cpu.py[i] - S.py[i]) > 0.01) moved++;
        if (Math.hypot(S.px[i] - 800, S.py[i] - 800) < 150) stirred++;
      }
      const ok = oneToOne && maxPosErr < 1e-3 && maxVelErr < 1e-3 && stirred > 0;
      cases.push({ groupCount, n, pass: ok, oneToOne, maxPosErr, maxVelErr, moved, stirred });
      sim.pointer.active = false;
    }
    return { pass: cases.every(c => c.pass) && errors.length === 0, cases, errors };
  });
}

async page => {
  // Stir strength scales the push on both engines, the stir area is a fixed
  // size on screen (so it reaches further when zoomed out), (a lone particle near the
  // stir point gains velocity in proportion to strength), and the panel's
  // Stir checkbox and the phone's floating Stir button share one state.
  //   playwright-cli run-code --filename=tests/stir.js
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim && window.__sim.camera);
  await page.evaluate(() => window.__sim.ready);   // wait for startup auto-size
  const defaults = await page.evaluate(() => ({ strength: window.__sim.state.stirStrength, enabled: window.__sim.state.stirEnabled }));

  const speeds = await page.evaluate(async () => {
    const sim = window.__sim;
    sim.state.paused = true;
    const out = {};
    for (const eng of ['cpu', 'webgpu']){
      await sim.setEngine(eng);
      const cx = sim.state.spaceSize / 2, cy = sim.state.spaceSize / 2;
      const speedAt = async (strength) => {
        sim.engine.load({ n: 1, px: Float32Array.of(cx), py: Float32Array.of(cy),
          vx: Float32Array.of(0), vy: Float32Array.of(0), kind: Uint8Array.of(0) });
        sim.state.stirStrength = strength;
        Object.assign(sim.pointer, { active: true, x: cx + 60, y: cy });
        sim.stepN(1);
        const p = await sim.engine.readParticles();
        sim.pointer.active = false;
        return Math.hypot(p.vx[0], p.vy[0]);
      };
      out[eng] = { s2: await speedAt(2), s8: await speedAt(8) };
      // Stir area is 90 CSS px on screen: a particle 600 world units away is
      // inside it at zoom 0.1 (900 units) and outside at zoom 1 (90 units).
      const reachAt = async (zoom) => {
        sim.camera.zoom = zoom;
        sim.engine.load({ n: 1, px: Float32Array.of(cx), py: Float32Array.of(cy),
          vx: Float32Array.of(0), vy: Float32Array.of(0), kind: Uint8Array.of(0) });
        sim.state.stirStrength = 4;
        Object.assign(sim.pointer, { active: true, x: cx + 600, y: cy });
        sim.stepN(1);
        const p = await sim.engine.readParticles();
        sim.pointer.active = false;
        return Math.hypot(p.vx[0], p.vy[0]);
      };
      out[eng].zoomedOut = await reachAt(0.1);
      out[eng].zoomedIn = await reachAt(1);
    }
    return out;
  });

  // Panel checkbox and floating button stay in sync (button visible on phones).
  const sync = await page.evaluate(() => {
    const sim = window.__sim;
    const row = [...document.querySelectorAll('#controls .tp-lblv')]
      .find(el => el.querySelector('.tp-lblv_l')?.textContent.trim() === 'Stir');
    const box = row && row.querySelector('input[type="checkbox"]');
    const btn = document.getElementById('stirToggle');
    if (!box || !btn) return { found: false, box: !!box, btn: !!btn };
    const before = sim.state.stirEnabled;
    box.click();
    const afterBox = { state: sim.state.stirEnabled, pressed: btn.getAttribute('aria-pressed') };
    btn.click();
    const afterBtn = { state: sim.state.stirEnabled, checked: box.checked };
    return { found: true, before, afterBox, afterBtn };
  });

  const ratio = (e) => e.s8 / e.s2;
  const checks = {
    cpuMoves: speeds.cpu.s2 > 0,
    gpuMoves: speeds.webgpu.s2 > 0,
    cpuScales: Math.abs(ratio(speeds.cpu) - 4) < 1e-3,
    gpuScales: Math.abs(ratio(speeds.webgpu) - 4) < 1e-3,
    defaults: defaults.strength === 4 && defaults.enabled === false,
    screenSizedCpu: speeds.cpu.zoomedOut > 0 && speeds.cpu.zoomedIn === 0,
    screenSizedGpu: speeds.webgpu.zoomedOut > 0 && speeds.webgpu.zoomedIn === 0,
    controlsFound: sync.found,
    boxTurnsOn: sync.found && sync.before === false && sync.afterBox.state === true && sync.afterBox.pressed === 'true',
    buttonTurnsOff: sync.found && sync.afterBtn.state === false && sync.afterBtn.checked === false
  };
  return { pass: Object.values(checks).every(Boolean), checks, speeds, sync };
}

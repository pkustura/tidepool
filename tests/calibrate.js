async page => {
  // Auto-size math (js/calibrate.js chooseSize) with fixed timings, plus the
  // grid rule that keeps very large tanks within the GPU's 512 x 512 cells.
  //   playwright-cli run-code --filename=tests/calibrate.js
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim && window.__sim.stepN);
  await page.evaluate(() => window.__sim.ready);   // wait for startup auto-size
  return await page.evaluate(async () => {
    const results = {};
    const eq = (name, got, want) => {
      results[name] = { pass: JSON.stringify(got) === JSON.stringify(want), got, want };
    };
    let mod;
    try { mod = await import('/js/calibrate.js'); }
    catch (e) { return { pass: false, why: 'import failed: ' + e.message }; }
    const { chooseSize } = mod;

    eq('gpuDesktop', chooseSize({ engine:'webgpu', probeN:100000, msPerStep:2.0, viewMinCss:1200 }), { population:240000, spaceSize:8800 });
    eq('gpuPhone',   chooseSize({ engine:'webgpu', probeN:100000, msPerStep:0.5, viewMinCss:393 }),  { population:61000,  spaceSize:4400 });
    eq('cpuFast',    chooseSize({ engine:'cpu',    probeN:20000,  msPerStep:1.0, viewMinCss:1200 }), { population:50000,  spaceSize:4000 });
    eq('cpuSlow',    chooseSize({ engine:'cpu',    probeN:20000,  msPerStep:30,  viewMinCss:1200 }), { population:10000,  spaceSize:1800 });
    eq('gpuMax',     chooseSize({ engine:'webgpu', probeN:100000, msPerStep:0.01, viewMinCss:4000 }).population, 1000000);
    eq('zeroMs',     chooseSize({ engine:'webgpu', probeN:100000, msPerStep:0,   viewMinCss:800 }), null);
    eq('nanMs',      chooseSize({ engine:'webgpu', probeN:100000, msPerStep:NaN, viewMinCss:800 }), null);

    // Grid rule: cellSize = max(20, reach, ceil(max(world) / 512)).
    const sim = window.__sim;
    const saved = { reach: sim.state.reach, spaceSize: sim.state.spaceSize };
    const gridAt = (spaceSize, reach) => {
      sim.state.spaceSize = spaceSize; sim.state.reach = reach;
      let threw = null;
      try { sim.applyDynamics(); } catch (e) { threw = e.message; }
      const g = sim.gridDims();
      return { cells: g.cols * g.rows, cellSize: g.cellSize, threw };
    };
    const big = gridAt(20000, 15);
    results.bigGrid = { pass: big.cells <= 512 * 512 && !big.threw, got: big };
    const usual = gridAt(1600, 35);
    results.usualGrid = { pass: usual.cellSize === 35 && !usual.threw, got: usual };
    sim.state.reach = saved.reach; sim.state.spaceSize = saved.spaceSize;
    try { sim.applyDynamics(); } catch {}

    const failed = Object.keys(results).filter(k => !results[k].pass);
    return { pass: failed.length === 0, failed, results };
  });
}

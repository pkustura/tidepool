async page => {
  // Device cost model, auto-size and cap math (js/calibrate.js) with fixed
  // costs, plus the grid rule that keeps very large tanks within the GPU's
  // 512 x 512 cells.
  //   playwright-cli run-code --filename=tests/calibrate.js
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim && window.__sim.stepN);
  await page.evaluate(() => window.__sim.ready);   // wait for startup auto-size
  return await page.evaluate(async () => {
    const results = {};
    const eq = (name, got, want) => {
      results[name] = { pass: JSON.stringify(got) === JSON.stringify(want), got, want };
    };
    const ok = (name, pass, got) => { results[name] = { pass: !!pass, got }; };
    const near = (a, b, tol) => Math.abs(a - b) <= tol * Math.abs(b);
    let mod;
    try { mod = await import('/js/calibrate.js'); }
    catch (e) { return { pass: false, why: 'import failed: ' + e.message }; }
    const { candidates, predictMs, solveCost, usableCost, readCosts, chooseSize, capBudget,
            capsFor, fitToCaps, fitDynamics, PROBE, probeSpace, DEFAULT_COST, TARGET_DENSITY } = mod;
    if (!capsFor) return { pass: false, why: 'capsFor missing' };

    // --- candidates per particle ---
    // Open tank: density in the seeded square (the middle 80%) x 9 cells.
    ok('openTank', near(candidates(1000000, 17800, 35), 1000000 / (0.64 * 17800 ** 2) * 9 * 35 * 35, 0.01), candidates(1000000, 17800, 35));
    // Walls clip the scan: bench-grid.js counted 1017 at 2,000/600/150.
    ok('walls', near(candidates(2000, 600, 150), 1017, 0.1), candidates(2000, 600, 150));
    // A cell bigger than reach costs what the cell costs, not the reach.
    eq('cellFloor', candidates(5000, 1200, 15), candidates(5000, 1200, 20));
    eq('wideTankCell', candidates(1000000, 20000, 15), candidates(1000000, 20000, 40));

    // --- probes -> cost, round trip ---
    const trueCost = { perParticle: 9e-5, perCandidate: 1e-6 };
    const probesOf = (cost, engine) => PROBE[engine].reach.map((reach) => ({ reach,
      msPerStep: predictMs(cost, { population: PROBE[engine].n, spaceSize: probeSpace(engine), reach }) }));
    const solved = solveCost('cpu', probesOf(trueCost, 'cpu'));
    ok('roundTrip', near(solved.perParticle, 9e-5, 1e-3) && near(solved.perCandidate, 1e-6, 1e-3), solved);
    // Reversed timings (noise) still give a usable, cautious cost.
    const rev = probesOf(trueCost, 'cpu').map((p) => ({ ...p }));
    [rev[0].msPerStep, rev[1].msPerStep] = [rev[1].msPerStep, rev[0].msPerStep];
    const noisy = solveCost('cpu', rev);
    ok('reversedIsCautious', usableCost(noisy) && rev.every((p) =>
      predictMs(noisy, { population: PROBE.cpu.n, spaceSize: probeSpace('cpu'), reach: p.reach }) >= p.msPerStep * 0.999), noisy);
    for (const [k, v] of [['zero', 0], ['nan', NaN], ['inf', Infinity], ['neg', -1]])
      eq('bad_' + k, solveCost('cpu', [{ reach: 15.5, msPerStep: v }, { reach: 60.5, msPerStep: 5 }]), null);

    // --- cache entries ---
    eq('cacheNull', readCosts(null), {});
    eq('cacheJunk', readCosts('not json'), {});
    eq('cacheArray', readCosts('[1,2]'), {});
    eq('cacheV1Entry', readCosts(JSON.stringify({ webgpu: { probeN: 100000, msPerStep: 0.5 } })), {});
    eq('cacheMixed', readCosts(JSON.stringify({ cpu: trueCost, webgpu: { perParticle: -1, perCandidate: 1 }, x: trueCost })), { cpu: trueCost });
    eq('cacheStrings', readCosts(JSON.stringify({ cpu: { perParticle: '1', perCandidate: '1' } })), {});

    // --- auto-size ---
    const fast = { perParticle: 1e-6, perCandidate: 1.8e-8 };
    const size = chooseSize({ engine: 'webgpu', cost: fast, reach: 35, viewMinCss: 1200 });
    eq('autoScreenCap', size, { population: 657000, spaceSize: 14400 });
    eq('autoPhone', chooseSize({ engine: 'webgpu', cost: fast, reach: 35, viewMinCss: 393 }), { population: 61000, spaceSize: 4400 });
    const slow = { perParticle: 1e-4, perCandidate: 1e-6 };
    const cpuAuto = chooseSize({ engine: 'cpu', cost: slow, reach: 35, viewMinCss: 1200 });
    ok('autoCpuBudget', cpuAuto.population > 28000 && cpuAuto.population < 33000, cpuAuto);
    ok('autoCountsReach', chooseSize({ engine: 'cpu', cost: slow, reach: 80, viewMinCss: 1200 }).population < cpuAuto.population * 0.6);
    eq('autoFloor', chooseSize({ engine: 'cpu', cost: { perParticle: 1e-2, perCandidate: 1e-4 }, reach: 35, viewMinCss: 1200 }), { population: 10000, spaceSize: 1800 });
    eq('autoUnusable', chooseSize({ engine: 'cpu', cost: null, reach: 35, viewMinCss: 1200 }), null);

    // --- caps: every one of the three limits is the last step that fits ---
    const SET = [['cpu', slow], ['webgpu', fast], ['webgpu', { perParticle: 1e-5, perCandidate: 3e-7 }],
      ['cpu', { perParticle: 1e-2, perCandidate: 1e-4 }], ['cpu', DEFAULT_COST.cpu], ['webgpu', DEFAULT_COST.webgpu]];
    const HARD = { cpu: 50000, webgpu: 4000000 };
    const bad = [];
    for (const [engine, cost] of SET){
      const budget = capBudget(engine, cost);
      const fits = (d) => predictMs(cost, d) <= budget;
      for (const population of [200, 5000, 20000, 50000, 300000, 1000000, 4000000]) for (const spaceSize of [600, 2600, 4000, 9000, 20000, 40000]) for (const reach of [15, 35, 80, 150]){
        const d = fitToCaps(engine, cost, { population, spaceSize, reach });
        const where = JSON.stringify({ engine, cost, population, spaceSize, reach, d });
        if (!fits(d) && !(d.population === 200 && d.reach === 15)) bad.push('infeasible ' + where);
        if (d.population < 200 || d.population > HARD[engine] || d.population % 100) bad.push('population ' + where);
        if (d.spaceSize < 600 || d.spaceSize > 40000 || d.spaceSize % 200) bad.push('space ' + where);
        if (d.reach < 15 || d.reach > 150 || d.reach % 5) bad.push('reach ' + where);
        if (d.population > population || d.spaceSize > spaceSize || d.reach > reach) bad.push('grew ' + where);
        const c = capsFor(engine, cost, d);
        // The current settings are always inside their own caps...
        if (!(d.population <= c.populationMax && d.reach <= c.reachMax && d.spaceSize >= c.spaceMin)) bad.push('stranded ' + where + JSON.stringify(c));
        if (!fits(d)) continue;
        // ...each cap fits with the other two held, and one step more does not.
        if (!fits({ ...d, population: c.populationMax }) || !fits({ ...d, reach: c.reachMax }) || !fits({ ...d, spaceSize: c.spaceMin })) bad.push('cap over budget ' + where + JSON.stringify(c));
        if (c.populationMax < HARD[engine] && fits({ ...d, population: c.populationMax + 100 })) bad.push('pop slack ' + where);
        if (c.reachMax < 150 && fits({ ...d, reach: c.reachMax + 5 })) bad.push('reach slack ' + where);
        if (c.spaceMin > 600 && fits({ ...d, spaceSize: c.spaceMin - 200 })) bad.push('space slack ' + where);
      }
      // The auto-size floor is always allowed, however slow the device.
      const floor = engine === 'cpu' ? 10000 : 20000;
      const floorDims = { population: floor, spaceSize: Math.round(Math.sqrt(floor / TARGET_DENSITY) / 200) * 200, reach: 35 };
      if (!fits(floorDims)) bad.push('floor ' + engine);
    }
    ok('capsExhaustive', bad.length === 0, bad.slice(0, 5));

    // Fit keeps feasible settings untouched; otherwise keeps density and reach.
    eq('fitNoop', fitToCaps('webgpu', fast, { population: 282000, spaceSize: 9600, reach: 35 }), { population: 282000, spaceSize: 9600, reach: 35 });
    const big = { population: 200000, spaceSize: 9000, reach: 60 };
    const fitted = fitToCaps('cpu', slow, big);
    ok('fitDensity', near(fitted.population / fitted.spaceSize ** 2, 200000 / 9000 ** 2, 0.03) && fitted.reach === 60 && fitted.population < 200000, fitted);
    // Raising one thing lowers the room left for the other two.
    const base = { population: 10000, spaceSize: 4000, reach: 35 };
    const c0 = capsFor('cpu', slow, base);
    const cReach = capsFor('cpu', slow, { ...base, reach: 100 }), cDense = capsFor('cpu', slow, { ...base, spaceSize: 1600 }), cPop = capsFor('cpu', slow, { ...base, population: 25000 });
    ok('reachTightens', cReach.populationMax < c0.populationMax && cReach.spaceMin > c0.spaceMin, [c0, cReach]);
    ok('densityTightens', cDense.populationMax < c0.populationMax && cDense.reachMax < c0.reachMax, [c0, cDense]);
    ok('popTightens', cPop.reachMax < c0.reachMax && cPop.spaceMin > c0.spaceMin, [c0, cPop]);

    // Randomize: population is never touched (no reseed); reach and space fit.
    const rolls = [];
    for (const [engine, cost] of SET) for (const reach of [15, 60, 150]) for (const spaceSize of [600, 4000, 12000]){
      const population = Math.min(HARD[engine], capsFor(engine, cost, { population: 200, spaceSize: 40000, reach: 15 }).populationMax);
      const d = fitDynamics(engine, cost, { population, spaceSize, reach });
      if (d.population !== population || predictMs(cost, d) > capBudget(engine, cost) || d.reach % 5 || d.reach < 15 || d.spaceSize % 200) rolls.push({ engine, cost, reach, spaceSize, d });
    }
    ok('randomizeFits', rolls.length === 0, rolls.slice(0, 3));
    // Rolls spread over the allowed range rather than piling up at its end.
    const hi = capsFor('cpu', slow, { population: 20000, spaceSize: 2600, reach: 15 }).reachMax;
    const spread = new Set([15, 50, 100, 150].map((reach) => fitDynamics('cpu', slow, { population: 20000, spaceSize: 2600, reach }).reach));
    ok('randomizeSpreads', hi < 150 && spread.size >= 3 && Math.max(...spread) === hi, [...spread, hi]);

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
    const bigGrid = gridAt(20000, 15);
    results.bigGrid = { pass: bigGrid.cells <= 512 * 512 && !bigGrid.threw, got: bigGrid };
    const usual = gridAt(1600, 35);
    results.usualGrid = { pass: usual.cellSize === 35 && !usual.threw, got: usual };
    sim.state.reach = saved.reach; sim.state.spaceSize = saved.spaceSize;
    try { sim.applyDynamics(); } catch {}

    const failed = Object.keys(results).filter(k => !results[k].pass);
    return { pass: failed.length === 0, failed, results: Object.fromEntries(failed.map(k => [k, results[k]])) };
  });
}

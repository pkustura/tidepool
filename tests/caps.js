async page => {
  // Device caps in the app: Population, Space and Reach share one budget
  // measured from the device. Costs are planted in the cache so the limits
  // don't depend on the machine running the test.
  //   playwright-cli run-code --filename=tests/caps.js
  const url = 'http://localhost:8934/index.html';
  const KEY = 'tidepool-autosize-v2', OLD_KEY = 'tidepool-autosize-v1';
  const COST = { webgpu: { perParticle: 1e-5, perCandidate: 3e-7 }, cpu: { perParticle: 1e-4, perCandidate: 2e-6 } };
  await page.setViewportSize({ width: 1280, height: 1000 });

  const load = async (cache, hash = '') => {
    await page.goto(url);
    await page.evaluate(() => window.__sim.ready);   // or its startup probe would fill the cache again
    await page.evaluate(([k, v]) => { localStorage.clear(); if (v) localStorage.setItem(k, v); }, [KEY, cache && JSON.stringify(cache)]);
    await page.goto('about:blank');
    await page.goto(url + hash);
    await page.waitForFunction(() => window.__sim);
    await page.evaluate(() => window.__sim.ready);
    if (!(await page.evaluate(() => !!window.__sim.caps))) return false;
    await page.evaluate(() => {
      window.__sim.state.paused = true;
      if (!document.body.classList.contains('settings-open')) document.getElementById('btnSettings').click();
    });
    return true;
  };
  // Everything the checks need, with the budget worked out by the real module.
  const snap = () => page.evaluate(async () => {
    const s = window.__sim, c = await import('/js/calibrate.js');
    const { population, spaceSize, reach } = s.state;
    const cost = s.cost();
    return { engine: s.engine.name, population, spaceSize, reach, caps: s.caps(), cost,
      ms: c.predictMs(cost, { population, spaceSize, reach }), budget: c.capBudget(s.engine.name, cost),
      want: c.capsFor(s.engine.name, cost, { population, spaceSize, reach }),
      n: (await s.particles()).n, loads: window.__loads, mass: Array.from(s.rules.mass).join() };
  });
  // Counts reseeds: loads of a different colony. Changing the space reloads
  // the same particles rescaled into the new tank (same count, same groups in
  // the same order), which keeps the colony and isn't counted.
  const countLoads = () => page.evaluate(async () => {
    const e = window.__sim.engine, orig = e.load;
    window.__loads = 0;
    if (e.counted) return;
    e.counted = true;
    const now = await window.__sim.particles();
    let last = now.kind.slice(0, now.n);
    e.load = (c) => {
      const kinds = c.kind.slice(0, c.n);
      const same = last && last.length === kinds.length && last.every((k, i) => k === kinds[i]);
      if (!same) window.__loads++;
      last = kinds;
      orig(c);
    };
  });
  const row = (label) => page.locator('#controls .tp-lblv', { has: page.locator('.tp-lblv_l', { hasText: new RegExp(`^${label}(How|Size|$)`) }) });
  const type = async (label, value) => {
    const input = row(label).locator('input');
    await input.fill(String(value));
    await input.press('Enter');
    await page.waitForTimeout(60);
    return Number((await input.inputValue()).replace(/,/g, ''));
  };
  const drag = async (label, from, to) => {
    const b = await row(label).locator('.tp-sldv_t').boundingBox();
    const x = (f) => b.x + 2 + (b.width - 4) * f, y = b.y + b.height / 2;
    await page.mouse.move(x(from), y);
    await page.mouse.down();
    const seen = [];
    for (let i = 1; i <= 12; i++){
      await page.mouse.move(x(from + (to - from) * i / 12), y);
      seen.push(await page.evaluate(() => ({ loads: window.__loads, population: window.__sim.state.population })));
    }
    await page.mouse.up();
    await page.waitForTimeout(60);
    return seen;
  };
  const fits = (s) => s.ms <= s.budget;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const checks = {}, detail = {};

  // --- startup and typing past a limit ---
  if (!(await load(COST))) return { pass: false, why: '__sim.caps missing' };
  const start = detail.start = await snap();
  checks.startFits = fits(start) && same(start.caps, start.want);
  await countLoads();
  const typedPop = await type('Population', 999999);
  const atPop = detail.atPop = await snap();
  checks.popClamped = typedPop === start.caps.populationMax && atPop.population === typedPop && atPop.n === typedPop && fits(atPop);
  checks.popReseedsOnce = atPop.loads === 1;
  checks.popTightensOthers = atPop.caps.reachMax < start.caps.reachMax && atPop.caps.spaceMin > start.caps.spaceMin;
  const typedReach = await type('Reach', 150);
  const atReach = await snap();
  checks.reachClamped = typedReach === atPop.caps.reachMax && atReach.reach === typedReach && fits(atReach);
  checks.reachKeepsColony = atReach.loads === 1 && atReach.population === atPop.population && atReach.n === atPop.n;
  await type('Population', 20000);
  const relaxed = await snap();
  checks.loweringRelaxes = relaxed.caps.reachMax > atReach.caps.reachMax && relaxed.caps.spaceMin < atReach.caps.spaceMin;

  // --- dragging: the other sliders' limits move, the colony doesn't ---
  await countLoads();
  const before = await snap();
  const seen = await drag('Space', 0.5, -0.3);
  const afterDrag = detail.afterDrag = await snap();
  checks.dragNoReseed = seen.every((s) => s.loads === 0 && s.population === before.population) && afterDrag.n === before.n;
  checks.dragStopsAtCap = afterDrag.spaceSize === before.caps.spaceMin && fits(afterDrag);
  checks.dragTightens = afterDrag.caps.populationMax < before.caps.populationMax;
  await countLoads();
  const seenPop = await drag('Population', 0.2, 0.9);
  const afterPop = await snap();
  checks.popDragCommitsOnRelease = seenPop.every((s) => s.loads === 0) && afterPop.loads === 1 && afterPop.n === afterPop.population && fits(afterPop);

  // --- Randomize: fits, and never reseeds ---
  await countLoads();
  const pre = await snap();
  const rolls = [];
  for (let i = 0; i < 10; i++){
    await page.locator('button', { hasText: 'Randomize motion' }).click();
    rolls.push(await snap());
  }
  checks.randomizeFits = rolls.every(fits) && rolls.every((r) => same(r.caps, r.want));
  checks.randomizeNoReseed = rolls.every((r) => r.loads === 0 && r.population === pre.population && r.mass === pre.mass);

  // --- history entry over the caps (as after an engine switch) ---
  await load(COST);
  await page.evaluate(() => {
    const s = window.__sim;
    Object.assign(s.state, { population: 600000, spaceSize: 9000, reach: 60 });
    s.newColony(); s.newColony();
  });
  // Settings from code aren't judged; the panel just must not be stranded.
  const over = await snap();
  checks.overNotRewritten = over.population === 600000 && over.reach === 60;
  await page.locator('#btnPrev').click();
  const back = detail.back = await snap();
  const density = (s) => s.population / (s.spaceSize ** 2);
  const closeTo = (a, b) => Math.abs(a - b) / b < 0.04;
  checks.historyFits = fits(back) && back.n === back.population && back.population < 600000 && same(back.caps, back.want);
  checks.historyCharacter = back.reach === 60 && closeTo(density(back), 600000 / 9000 ** 2);
  const shown = async (label) => Number((await row(label).locator('input').inputValue()).replace(/,/g, ''));
  checks.historyPanel = await shown('Population') === back.population && await shown('Space') === back.spaceSize && await shown('Reach') === back.reach;

  // --- shared link over the caps ---
  const code = await page.evaluate(async () => {
    const { encodeRecipe } = await import('/js/share.js');
    const s = window.__sim, h = s.history.entries()[0];
    return encodeRecipe({ ...h, specimenNo: 77, population: 1000000, spaceSize: 10000, reach: 120 });
  });
  await load(COST, '#c=' + code);
  const linked = detail.linked = await snap();
  checks.linkFits = fits(linked) && linked.n === linked.population && linked.reach === 120 && closeTo(density(linked), 0.01);
  checks.linkEntry = await page.evaluate(() => {
    const s = window.__sim, e = s.history.entries()[0];
    return e.population === s.state.population && e.spaceSize === s.state.spaceSize;
  });

  // --- engine switch from the panel: an unmeasured engine is measured ---
  await load({ webgpu: COST.webgpu });
  const gpuBefore = await snap();
  await page.locator('.section[data-section="view"] select', { hasText: 'WebGPU' }).selectOption({ label: 'CPU' });
  await page.waitForFunction((k) => (JSON.parse(localStorage.getItem(k)) || {}).cpu, KEY, { timeout: 20000 }).catch(() => {});
  await page.waitForFunction(() => window.__sim.engine.name === 'cpu' && !window.__sim.measuring, null, { timeout: 20000 });
  const onCpu = detail.onCpu = await snap();
  checks.switchMeasures = onCpu.engine === 'cpu' && !same(onCpu.cost, gpuBefore.cost)
    && await page.evaluate((k) => !!JSON.parse(localStorage.getItem(k)).cpu && !!JSON.parse(localStorage.getItem(k)).webgpu, KEY);
  checks.switchFits = fits(onCpu) && onCpu.population <= 50000 && onCpu.n === onCpu.population && same(onCpu.caps, onCpu.want) && onCpu.reach === gpuBefore.reach;

  // --- switching back while the new engine is still being measured: the grid
  // and tank must be the colony's own again, not the probe's. (Only a WebGPU
  // probe can be interrupted: the CPU one runs in a single task. WebGPU is
  // left unmeasured by switching away during the startup probe.) ---
  await load({ cpu: COST.cpu });
  await page.evaluate(([k, c]) => localStorage.setItem(k, JSON.stringify({ cpu: c })), [KEY, COST.cpu]);
  await page.goto('about:blank');
  await page.addInitScript(() => {
    const poll = () => {
      const s = window.__sim;
      if (window.__interrupted || !s) { if (!window.__interrupted) setTimeout(poll, 0); return; }
      if (s.engine.name === 'webgpu' && s.measuring && s.state.reach !== 35 && sessionStorage.getItem('interrupt')){
        window.__interrupted = true;
        s.setEngine('cpu');
      } else setTimeout(poll, 0);
    };
    poll();
  });
  await page.goto(url);
  await page.evaluate(() => sessionStorage.setItem('interrupt', '1'));
  await page.evaluate(() => window.__sim.ready);
  await page.evaluate(([k, c]) => localStorage.setItem(k, JSON.stringify({ cpu: c })), [KEY, COST.cpu]);
  await page.goto('about:blank');
  await page.goto(url);
  await page.waitForFunction(() => window.__sim);
  await page.evaluate(() => window.__sim.ready);
  await page.evaluate(() => sessionStorage.removeItem('interrupt'));
  detail.backAndForth = await page.evaluate(async () => {
    const s = window.__sim, sel = [...document.querySelectorAll('#controls select')].find(e => [...e.options].some(o => o.textContent === 'WebGPU'));
    const pick = (text) => {
      sel.selectedIndex = [...sel.options].findIndex((o) => o.textContent === text);
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const startedOn = s.engine.name;
    pick('WebGPU');
    let waited = 0;
    while (!(s.engine.name === 'webgpu' && s.state.reach !== 35) && waited++ < 200) await new Promise((r) => setTimeout(r, 0));
    const probing = startedOn === 'cpu' && s.measuring && s.state.reach !== 35;
    pick('CPU');
    await new Promise((r) => setTimeout(r, 100));
    while (s.measuring) await new Promise((r) => setTimeout(r, 20));
    const g = s.gridDims(), real = (await s.particles());
    s.stepN(1);
    return { probing, engine: s.engine.name, reach: s.state.reach, spaceSize: s.state.spaceSize,
      population: s.state.population, n: real.n, world: (await import('/js/sim.js')).world.w, cell: g.cellSize, cols: g.cols,
      maxX: real.px.reduce((m, x) => Math.max(m, x), 0) };
  });
  const bf = detail.backAndForth;
  checks.backAndForthProbing = bf.probing;
  checks.backAndForth = bf.engine === 'cpu' && bf.reach === 35 && bf.n === bf.population
    && bf.cell === 35 && bf.cols === Math.ceil(bf.spaceSize / 35)
    && bf.maxX > bf.spaceSize * 0.85 && bf.maxX <= bf.spaceSize * 0.9 + 30 && bf.world === bf.spaceSize;

  // --- moving Space during a probe: that timing is discarded, not cached ---
  await load(COST);
  detail.spaceMid = await page.evaluate(async (k) => {
    const s = window.__sim;
    const run = s.autoSize({ force: true });
    s.state.spaceSize = 12000;
    s.applyDynamics();
    await run;
    return { cached: JSON.parse(localStorage.getItem(k)).webgpu, source: s.autoSizeSource };
  }, KEY);
  checks.spaceMidDiscarded = same(detail.spaceMid.cached, COST.webgpu);

  // --- device loss: same, without the panel ---
  await load(COST);
  await page.evaluate(() => { const s = window.__sim; Object.assign(s.state, { population: 250000, spaceSize: 7000 }); s.applyDynamics(); s.newColony(); s.loseGpu(); });
  await page.waitForFunction(() => window.__sim.engine.name === 'cpu' && !window.__sim.measuring, null, { timeout: 20000 });
  await page.waitForTimeout(300);
  const lost = detail.lost = await snap();
  checks.lossFits = lost.engine === 'cpu' && same(lost.cost, COST.cpu) && fits(lost) && lost.n === lost.population && same(lost.caps, lost.want);

  // --- cache: old or invalid entries are ignored and replaced ---
  await page.goto(url);
  await page.evaluate(() => window.__sim.ready);
  await page.evaluate(([k, old]) => {
    localStorage.clear();
    localStorage.setItem(old, JSON.stringify({ webgpu: { probeN: 100000, msPerStep: 0.5 } }));
    localStorage.setItem(k, JSON.stringify({ webgpu: { perParticle: null, perCandidate: 1 } }));
  }, [KEY, OLD_KEY]);
  await page.goto('about:blank');
  await page.goto(url);
  await page.waitForFunction(() => window.__sim);
  const t0 = Date.now();
  await page.evaluate(() => window.__sim.ready);
  const reprobed = detail.reprobed = { ...(await page.evaluate(([k, old]) => ({ source: window.__sim.autoSizeSource,
    cached: JSON.parse(localStorage.getItem(k)).webgpu, old: localStorage.getItem(old), reach: window.__sim.state.reach,
    probeMs: window.__sim.probeMs }), [KEY, OLD_KEY])), readyMs: Date.now() - t0 };
  checks.badCacheReprobed = reprobed.source === 'probe' && reprobed.cached.perCandidate > 0 && reprobed.cached.perParticle >= 0;
  checks.oldCacheDropped = reprobed.old === null;
  checks.probeLeavesReach = reprobed.reach === 35;
  // The probe must leave the colony's own rules in place.
  checks.probeLeavesRules = await page.evaluate(() => {
    const s = window.__sim;
    return s.rules.near.some((v) => v !== 0) && s.rules.mass.some((v) => v !== 1)
      && s.history.entries()[0].near.every((v, i) => v === s.rules.near[i]);
  });
  await page.evaluate(() => localStorage.clear());
  await page.evaluate(() => sessionStorage.clear());
  const failed = Object.keys(checks).filter((k) => !checks[k]);
  return { pass: failed.length === 0, failed, checks, detail: failed.length ? detail : { reprobed, onCpu: detail.onCpu } };
}

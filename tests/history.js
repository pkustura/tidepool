async page => {
  // Session history of colonies: every colony is kept as a recipe, the
  // action bar steps back and forth, tweaks made to a colony are kept,
  // New colony always appends, and restoring on CPU respects its limit.
  //   playwright-cli run-code --filename=tests/history.js
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim);
  await page.evaluate(() => window.__sim.ready);   // wait for startup auto-size
  if (!(await page.evaluate(() => !!window.__sim.history))) return { pass: false, why: '__sim.history missing' };

  const prev = () => page.locator('#btnPrev').click();
  const next = () => page.locator('#btnNext').click();
  const snap = () => page.evaluate(() => {
    const s = window.__sim, h = s.history;
    const list = [...document.querySelectorAll('#controls select')].find(sel => [...sel.options].some(o => o.textContent.startsWith('No. ')));
    const btn = (id) => document.getElementById(id);
    const bits = (a) => Array.from(new Uint32Array(Float32Array.from(a).buffer));
    return {
      index: h.currentIndex(), count: h.entries().length,
      specimens: h.entries().map(e => e.specimenNo),
      labels: list ? [...list.options].map(o => o.textContent) : null,
      selected: list ? list.selectedIndex : -1,
      shown: document.getElementById('specimenNo').textContent,
      groupCount: s.state.groupCount, momentum: s.state.momentum, population: s.state.population,
      rules: { near: bits(s.rules.near), far: bits(s.rules.far), mass: bits(s.rules.mass), weight: bits(s.rules.weight) },
      prevDisabled: btn('btnPrev')?.disabled, nextDisabled: btn('btnNext')?.disabled
    };
  });
  const checks = {};

  await page.evaluate(() => {
    const s = window.__sim; s.state.paused = true;
    s.state.groupCount = 2; s.newColony();
    s.state.groupCount = 6; s.newColony();
  });
  const at2 = await snap();
  checks.threeEntries = at2.count === 3 && at2.index === 2 && at2.nextDisabled === true;

  await prev();
  const at1 = await snap();
  await page.evaluate(() => { window.__sim.state.momentum = 0.6; });
  await next();
  await prev();
  const back1 = await snap();
  checks.rulesRestored = JSON.stringify(back1.rules) === JSON.stringify(at1.rules) && back1.groupCount === 2;
  checks.tweakKept = back1.momentum === 0.6;
  checks.specimenShown = back1.shown === String(back1.specimens[1]).padStart(4, '0');
  checks.seeded = await page.evaluate(async () => (await window.__sim.particles()).n === window.__sim.state.population);

  await prev();
  const at0 = await snap();
  checks.prevDisabledAtStart = at0.index === 0 && at0.prevDisabled === true;

  // Rapid stepping from the end lands consistently.
  await next(); await next();
  // force: the third click lands on the now-disabled button and is ignored,
  // as a real user's would be (an unforced click would wait for it to enable).
  const prevBtn = page.locator('#btnPrev');
  await Promise.all([1, 2, 3].map(() => prevBtn.click({ force: true })));
  await page.waitForTimeout(300);
  const rapid = await snap();
  checks.rapidConsistent = rapid.index === 0 && rapid.selected === 0 && rapid.groupCount === (await page.evaluate(() => window.__sim.history.entries()[0].groupCount));

  // New colony after going back appends and keeps everything.
  await next();
  const before = await snap();
  await page.evaluate(() => window.__sim.newColony());
  const appended = await snap();
  checks.appends = appended.count === 4 && appended.index === 3
    && JSON.stringify(appended.labels.slice(0, 3)) === JSON.stringify(before.labels.slice(0, 3))
    && appended.specimens[3] === Math.max(...before.specimens) + 1;

  // Restoring a big colony on CPU fits it to this device's CPU caps (50,000
  // at most), keeping its density.
  await page.evaluate(async () => {
    const s = window.__sim;
    s.state.population = 200000; s.newColony();
    s.newColony();
    await s.setEngine('cpu');
  });
  await prev();
  const clamped = await snap();
  checks.cpuClamp = clamped.population <= 50000 && await page.evaluate(async () => {
    const s = window.__sim, e = s.history.entries();
    const was = e[e.length - 2], d = was.population / was.spaceSize ** 2;
    const now = s.state.population / s.state.spaceSize ** 2;
    return (await s.particles()).n === s.state.population && Math.abs(now - d) / d < 0.04
      && s.state.population <= s.caps().populationMax;
  });

  // A real mouse drag of the Group slider makes one new colony on release,
  // and leaves the running colony alone mid-drag.
  await page.evaluate(() => { if (!document.body.classList.contains('settings-open')) document.getElementById('btnSettings').click(); });
  const groupRow = page.locator('#controls .tp-lblv', { has: page.locator('.tp-lblv_l', { hasText: /^Groups$/ }) });
  // Tweakpane's slider listens for mousedown on its track element.
  const box = await groupRow.locator('.tp-sldv_t').boundingBox();
  const beforeDrag = await page.evaluate(() => ({ n: window.__sim.history.entries().length, g: window.__sim.state.groupCount }));
  await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + box.width - 2 - (box.width - 4) * i / 10, box.y + box.height / 2);
  const midDrag = await page.evaluate(() => ({ n: window.__sim.history.entries().length, g: window.__sim.state.groupCount }));
  await page.mouse.up();
  await page.waitForTimeout(200);
  const afterDrag = await page.evaluate(() => ({ n: window.__sim.history.entries().length, g: window.__sim.state.groupCount }));
  checks.groupDragOneEntry = afterDrag.n === beforeDrag.n + 1 && afterDrag.g === 1;
  checks.groupDragNoMidChange = midDrag.n === beforeDrag.n && midDrag.g === beforeDrag.g;

  // Every entry's group count matches its matrices (Group writes the next
  // colony's count into state before the old colony is saved).
  checks.entriesConsistent = await page.evaluate(() => window.__sim.history.entries().every(e =>
    e.near.length === e.groupCount ** 2 && e.far.length === e.groupCount ** 2 &&
    e.mass.length === e.groupCount && e.weight.length === e.groupCount));

  return { pass: Object.values(checks).every(Boolean), checks, labels: appended.labels, beforeDrag, midDrag, afterDrag };
}

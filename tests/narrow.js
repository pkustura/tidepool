async page => {
  // Under 900px wide: a compact bar, and the settings as tabs in a bottom
  // sheet. Crossing the breakpoint leaves nothing stuck or overlapping.
  //   playwright-cli run-code --filename=tests/narrow.js
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://localhost:8934/index.html');
  await page.evaluate(() => localStorage.removeItem('tidepool-settings-open'));
  await page.reload();
  await page.waitForFunction(() => window.__sim);
  await page.evaluate(() => window.__sim.ready);
  if (!(await page.evaluate(() => !!document.getElementById('sectionTabs')))) return { pass: false, why: '#sectionTabs missing' };
  const checks = { barFits: true, barButtons: true, everySection: true, sheetCap: true, sheetAboveBar: true, sheetInside: true };
  const names = ['colony', 'affinities', 'species', 'motion', 'view'];
  const detail = {};

  await page.evaluate(() => { window.__sim.state.groupCount = 6; window.__sim.newColony(); });
  for (const [width, height] of [[390, 844], [360, 740], [820, 1100]]){
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(150);
    const bar = await page.evaluate(() => {
      const b = document.getElementById('actionBar').getBoundingClientRect();
      const shown = [...document.querySelectorAll('#actionBar button')].filter(e => e.getClientRects().length);
      return { left: b.left, right: b.right, w: innerWidth, ids: shown.map(e => e.id).join(),
        big: shown.every(e => e.getBoundingClientRect().height >= 44 && e.scrollWidth <= e.clientWidth) };
    });
    detail[width] = { bar };
    if (!(bar.left >= 0 && bar.right <= bar.w && bar.big)) checks.barFits = false;
    if (bar.ids !== 'btnPrev,btnNew,btnNext,stirToggle,btnShare,btnSettings') checks.barButtons = false;

    if (!(await page.evaluate(() => document.body.classList.contains('settings-open')))) await page.click('#btnSettings');
    for (const name of names){
      await page.click(`#sectionTabs [data-tab="${name}"]`);
      const r = await page.evaluate(() => {
        const shown = [...document.querySelectorAll('.section')].filter(e => e.getClientRects().length).map(e => e.dataset.section).join();
        const body = [...document.querySelectorAll('.section-body')].filter(e => e.getClientRects().length).length;
        const s = document.getElementById('controls').getBoundingClientRect(), b = document.getElementById('actionBar').getBoundingClientRect();
        const sel = [...document.querySelectorAll('#sectionTabs [aria-selected="true"]')].map(e => e.dataset.tab).join();
        return { shown, body, sel, h: s.height, bottom: s.bottom, left: s.left, right: s.right, top: s.top, barTop: b.top, ih: innerHeight, iw: innerWidth };
      });
      if (r.shown !== name || r.sel !== name || r.body !== 1) checks.everySection = false;
      if (r.h > r.ih * 0.55 + 1) checks.sheetCap = false;
      if (r.bottom > r.barTop) checks.sheetAboveBar = false;
      if (r.left < 0 || r.right > r.iw) checks.sheetInside = false;
    }
    detail[width].tabsFit = await page.evaluate(() => {
      const t = document.getElementById('sectionTabs'); return t.scrollWidth <= t.clientWidth;
    });
    if (!detail[width].tabsFit) checks.everySection = false;
  }

  // Arrow keys move between tabs.
  await page.focus('#sectionTabs [data-tab="view"]');
  await page.keyboard.press('ArrowRight');
  checks.arrowsWrap = await page.evaluate(() => document.activeElement.dataset.tab === 'colony'
    && document.querySelector('.section[data-section="colony"]').getClientRects().length > 0);
  await page.keyboard.press('ArrowLeft');
  checks.arrowsBack = await page.evaluate(() => document.activeElement.dataset.tab === 'view');

  // Pause and Scatter in the sheet; Pause's label agrees in both places.
  await page.click('#sheetActions [data-action="pause"]');
  const paused = await page.evaluate(() => ({ p: window.__sim.state.paused,
    labels: [document.getElementById('btnPause').textContent, document.querySelector('#sheetActions [data-action="pause"]').textContent].join() }));
  const sum = () => page.evaluate(async () => (await window.__sim.particles()).px.slice(0, 200).reduce((a, b) => a + b, 0));
  const s0 = await sum();
  await page.click('#sheetActions [data-action="scatter"]');
  await page.waitForTimeout(800);
  checks.actionsWork = paused.p === true && paused.labels === 'Resume,Resume' && s0 !== await sum();

  // Tapping a cell opens the slider inside the window.
  await page.setViewportSize({ width: 360, height: 740 });
  await page.click('#sectionTabs [data-tab="affinities"]');
  checks.cellsBig = await page.evaluate(() => [...document.querySelectorAll('button.cell')].every(c => c.getBoundingClientRect().width >= 32));
  const pop = () => page.evaluate(() => {
    const e = document.getElementById('affinityPopover'); if (!e.getClientRects().length) return null;
    const r = e.getBoundingClientRect();
    return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  });
  checks.affinityTap = true;
  for (const q of ['near"][data-index="0', 'near"][data-index="35', 'far"][data-index="17']){
    await page.click(`button.cell[data-band="${q}"]`);
    if (await pop() !== true) checks.affinityTap = false;
  }
  await page.click('#sectionTabs [data-tab="view"]');
  checks.tabCloses = await pop() === null;

  // Across the breakpoint and back.
  await page.click('#sectionTabs [data-tab="affinities"]');
  await page.click('button.cell[data-band="near"][data-index="0"]');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(200);
  const wide = await page.evaluate(() => ({
    sides: [...document.querySelectorAll('.side')].filter(e => e.getClientRects().length).length,
    sections: [...document.querySelectorAll('.section')].filter(e => e.getClientRects().length).length,
    tabs: document.getElementById('sectionTabs').getClientRects().length,
    sheetActions: document.getElementById('sheetActions').getClientRects().length }));
  checks.resize = await pop() === null && wide.sides === 2 && wide.sections === 5 && wide.tabs === 0 && wide.sheetActions === 0;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  checks.resizeBack = await page.evaluate(() => [...document.querySelectorAll('.section')].filter(e => e.getClientRects().length).length === 1);

  await page.evaluate(() => localStorage.removeItem('tidepool-settings-open'));
  await page.setViewportSize({ width: 1280, height: 800 });
  return { pass: Object.values(checks).every(Boolean), checks, detail, wide };
}

async page => {
  // Desktop settings: closed on a first visit, opened by the Settings button
  // or H, remembered across reloads, never overlapping the action bar, and
  // never moving the view.
  //   playwright-cli run-code --filename=tests/settings.js
  const url = 'http://localhost:8934/index.html';
  const KEY = 'tidepool-settings-open';
  const load = async () => {
    await page.goto(url);
    await page.waitForFunction(() => window.__sim);
    await page.evaluate(() => window.__sim.ready);
  };
  const read = () => page.evaluate(() => ({
    open: document.body.classList.contains('settings-open'),
    expanded: document.getElementById('btnSettings').getAttribute('aria-expanded'),
    sidesVisible: [...document.querySelectorAll('.side')].filter(e => e.getClientRects().length).length
  }));

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(url);
  await page.evaluate((k) => localStorage.removeItem(k), KEY);
  await load();
  if (!(await page.evaluate(() => !!document.getElementById('btnSettings')))) return { pass: false, why: '#btnSettings missing' };
  const checks = {};

  const first = await read();
  checks.closedFirst = !first.open && first.expanded === 'false' && first.sidesVisible === 0;

  const camera = () => page.evaluate(() => JSON.stringify({ c: window.__sim.camera,
    r: document.getElementById('canvasLayer').getBoundingClientRect() }));
  const cameraBefore = await camera();
  await page.click('#btnSettings');
  const opened = await read();
  checks.buttonOpens = opened.open && opened.expanded === 'true' && opened.sidesVisible === 2;
  checks.cameraStill = cameraBefore === await camera();

  await load();
  const reloaded = await read();
  checks.remembered = reloaded.open === true && reloaded.sidesVisible === 2;

  await page.keyboard.press('h');
  const afterH = await read();
  checks.hToggles = afterH.open === false && afterH.expanded === 'false';
  await page.keyboard.press('h');

  // A select and a number field swallow H; so do shortcuts.
  await page.locator('#controls select').first().focus();
  await page.keyboard.press('h');
  const inSelect = (await read()).open;
  await page.locator('#controls input[type="text"]').first().focus();
  await page.keyboard.press('h');
  const inField = (await read()).open;
  await page.keyboard.press('Escape');
  await page.evaluate(() => document.activeElement.blur());
  const withModifier = await page.evaluate(() => ['metaKey', 'ctrlKey', 'altKey', 'shiftKey'].every((mod) => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: mod === 'shiftKey' ? 'H' : 'h', [mod]: true, bubbles: true }));
    return document.body.classList.contains('settings-open');
  }));
  checks.hIgnoredInField = inSelect && inField && withModifier;

  checks.order = await page.evaluate(() => {
    const names = (sel) => [...document.querySelectorAll(sel + ' .section')].map(e => e.dataset.section).join();
    return names('.side-left') === 'colony,affinities,species' && names('.side-right') === 'motion,view';
  });
  checks.speciesFolded = await page.evaluate(() => [...document.querySelectorAll('.section')]
    .every(s => s.classList.contains('folded') === (s.dataset.section === 'species')));

  // Everything unfolded, at 8 groups (the most), at both sizes.
  await page.evaluate(() => {
    window.__sim.state.groupCount = 8; window.__sim.newColony();
    for (const s of document.querySelectorAll('.section.folded')) s.querySelector('.section-head').click();
  });
  checks.unfolds = await page.evaluate(() => !document.querySelector('.section.folded'));
  const layouts = [];
  for (const [width, height] of [[1280, 800], [900, 700]]){
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(200);
    layouts.push(await page.evaluate(() => {
      const box = (e) => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; };
      const bar = box(document.getElementById('actionBar')), tag = box(document.querySelector('.tag'));
      const left = box(document.querySelector('.side-left')), right = box(document.querySelector('.side-right'));
      const hits = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
      return { ok: !hits(left, bar) && !hits(right, bar) && !hits(left, right) && !hits(left, tag) && !hits(right, tag)
        && left.b <= bar.t && right.b <= bar.t && bar.l >= 0 && bar.r <= innerWidth, bar, tag, left, right };
    }));
  }
  checks.noOverlap = layouts.every(l => l.ok);

  // A side scrolls from anywhere on it, gaps and scrollbar edge included,
  // while the empty space below a short side still belongs to the pool.
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.waitForTimeout(150);
  const spots = await page.evaluate(() => {
    const side = document.querySelector('.side-left'), r = side.getBoundingClientRect();
    side.scrollTop = 0;
    const a = side.children[0].getBoundingClientRect();
    const at = (x, y) => document.elementFromPoint(x, y);
    const gap = { x: r.left + 100, y: a.bottom + 5 };
    return { gap, scrolls: side.scrollHeight > side.clientHeight, gapIsSide: side.contains(at(gap.x, gap.y)) };
  });
  const cam = await camera();
  await page.mouse.move(spots.gap.x, spots.gap.y);
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(300);
  const scrolled = await page.evaluate(() => document.querySelector('.side-left').scrollTop);
  checks.gapScrolls = spots.scrolls && spots.gapIsSide && scrolled > 0 && cam === await camera();
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.waitForTimeout(150);
  checks.poolBelowSide = await page.evaluate(() => {
    const last = document.querySelector('.side-right').lastElementChild.getBoundingClientRect();
    return last.bottom + 40 < innerHeight - 100
      && document.getElementById('canvasLayer').contains(document.elementFromPoint(last.left + 100, last.bottom + 40));
  });

  // The bar does what it says.
  await page.setViewportSize({ width: 1280, height: 800 });
  const n0 = await page.evaluate(() => window.__sim.history.entries().length);
  await page.click('#btnNew');
  const n1 = await page.evaluate(() => window.__sim.history.entries().length);
  await page.click('#btnPause');
  const paused = await page.evaluate(() => ({ p: window.__sim.state.paused, t: document.getElementById('btnPause').textContent.trim() }));
  await page.click('#btnPause');
  const resumed = await page.evaluate(() => ({ p: window.__sim.state.paused, t: document.getElementById('btnPause').textContent.trim() }));
  checks.bar = n1 === n0 + 1 && paused.p === true && paused.t === 'Resume' && resumed.p === false && resumed.t === 'Pause';

  await page.evaluate((k) => localStorage.removeItem(k), KEY);
  return { pass: Object.values(checks).every(Boolean), checks, layouts };
}

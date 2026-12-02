async page => {
  // Affinity editor: cells explain themselves on hover and focus, a click
  // reveals one slider that edits one value live, and it closes whenever the
  // grid it belongs to goes away.
  //   playwright-cli run-code --filename=tests/affinity-editor.js
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim);
  await page.evaluate(() => window.__sim.ready);
  await page.evaluate(() => {
    const s = window.__sim;
    s.state.paused = true;
    s.state.groupCount = 3; s.newColony();
    if (!document.body.classList.contains('settings-open')) document.getElementById('btnSettings').click();
  });
  if (!(await page.evaluate(() => !!document.querySelector('button.cell')))) return { pass: false, why: 'no button.cell' };
  const checks = {};
  const cell = (band, i) => `button.cell[data-band="${band}"][data-index="${i}"]`;
  const tip = () => page.evaluate(() => {
    const t = document.getElementById('affinityTip');
    return t && t.getClientRects().length ? t.textContent : null;
  });
  const pop = () => page.evaluate(() => {
    const all = [...document.querySelectorAll('#affinityPopover')].filter(e => e.getClientRects().length);
    if (!all.length) return { visible: false, count: 0 };
    const r = all[0].getBoundingClientRect(), i = all[0].querySelector('input[type=range]');
    return { visible: true, count: all.length, min: i.min, max: i.max, step: i.step, text: all[0].textContent,
      inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight };
  });
  const rules = () => page.evaluate(() => ({ near: [...window.__sim.rules.near], far: [...window.__sim.rules.far],
    gen: window.__sim.state.generation }));
  const slide = (v) => page.locator('#affinityPopover input[type=range]').fill(String(v));
  const changed = (a, b) => a.map((v, i) => v !== b[i] ? i : -1).filter(i => i >= 0).join();
  const color = (sel) => page.evaluate((q) => getComputedStyle(document.querySelector(q)).backgroundColor, sel);
  const resetDisabled = () => page.evaluate(() => document.getElementById('btnResetAffinities').disabled);

  // Tooltip, with the true sign of the value.
  await page.evaluate(() => { window.__sim.rules.near[1] = -0.42; window.__sim.rules.near[2] = 0.5; });
  await page.hover(cell('near', 1));
  const hoverTip = await tip();
  await page.mouse.move(640, 300);
  await page.focus(cell('near', 2));
  const focusTip = await tip();
  checks.tooltip = hoverTip === 'Near: how cyan responds to magenta, −0.42'
    && focusTip === 'Near: how cyan responds to lime, +0.50';
  await page.evaluate(() => window.__sim.resetAffinities());

  // Click reveals the slider; it edits one value with no reseed.
  checks.resetOffAtFirst = await resetDisabled() === true;
  const before = await rules(), partsBefore = await page.evaluate(async () => [...(await window.__sim.particles()).px.slice(0, 50)].join());
  const colorBefore = await color(cell('near', 1));
  await page.click(cell('near', 1));
  const opened = await pop();
  checks.opens = opened.visible && opened.min === '-1' && opened.max === '1' && opened.step === '0.01'
    && opened.inside && /repels/.test(opened.text) && /attracts/.test(opened.text) && /how cyan responds to magenta/.test(opened.text);
  const target = before.near[1] > 0 ? -0.95 : 0.95;
  await slide(target);
  const after = await rules();
  checks.writesOne = changed(before.near, after.near) === '1' && after.near[1] === Math.fround(target) && changed(before.far, after.far) === '';
  checks.noReseed = after.gen === before.gen
    && partsBefore === await page.evaluate(async () => [...(await window.__sim.particles()).px.slice(0, 50)].join());
  checks.recolors = colorBefore !== await color(cell('near', 1));
  checks.valueShown = (await pop()).text.includes(target > 0 ? '+0.95' : '−0.95');
  checks.resetOnAfterEdit = await resetDisabled() === false;

  // One at a time; Escape returns focus; the same cell and the pool close it.
  await page.click(cell('far', 0));
  checks.oneAtATime = (await pop()).count === 1;
  await page.keyboard.press('Escape');
  checks.escapeReturnsFocus = !(await pop()).visible && await page.evaluate(() => {
    const a = document.activeElement; return a.dataset.band === 'far' && a.dataset.index === '0';
  });
  // Escape works wherever focus is, and tabbing away closes it.
  await page.click(cell('near', 1));
  await page.click('#affinityPopover .aff-what');
  checks.staysOnOwnText = (await pop()).visible;
  await page.keyboard.press('Escape');
  checks.escapeAnywhere = !(await pop()).visible;
  await page.click(cell('near', 1));
  await page.keyboard.press('Shift+Tab');
  checks.focusOutCloses = !(await pop()).visible;
  // The tooltip never outlives the settings it describes.
  await page.click(cell('near', 1));
  await page.keyboard.press('Escape');
  await page.keyboard.press('h');
  checks.tipGoesWithSettings = await tip() === null;
  await page.keyboard.press('h');
  await page.hover(cell('near', 2));
  await page.keyboard.press('h');
  checks.hoverTipGoesWithSettings = await tip() === null;
  await page.mouse.move(640, 300);
  await page.keyboard.press('h');
  await page.click(cell('near', 1)); await page.click(cell('near', 1));
  checks.sameCellCloses = !(await pop()).visible;
  await page.click(cell('near', 1)); await page.mouse.click(640, 300);
  checks.outsideCloses = !(await pop()).visible;
  await page.focus(cell('near', 1)); await page.keyboard.press('Enter');
  checks.keyboardOpens = (await pop()).visible
    && await page.evaluate(() => document.activeElement.matches('#affinityPopover input'));
  await page.keyboard.press('h');
  checks.hStaysOpenWhileSliding = await page.evaluate(() => document.body.classList.contains('settings-open'));

  // New colony, history and hiding settings close it without writing.
  await page.evaluate(() => window.__sim.newColony());
  const fresh = await rules();
  // A late event from the closed slider must not write into the new colony.
  await page.evaluate(() => {
    const i = document.querySelector('#affinityPopover input');
    i.value = '0.77'; i.dispatchEvent(new Event('input', { bubbles: true }));
  });
  checks.lateInputIgnored = changed(fresh.near, (await rules()).near) === '' && changed(fresh.far, (await rules()).far) === '';
  checks.closesOnNew = !(await pop()).visible && await page.evaluate(() => window.__sim.affinitiesEdited() === false);
  await page.click(cell('near', 1));
  await page.evaluate(() => document.getElementById('btnPrev').click());
  checks.closesOnHistory = !(await pop()).visible;
  checks.editKept = (await rules()).near[1] === Math.fround(target);
  checks.resetOnAfterReturn = await resetDisabled() === false;
  await page.click('#btnResetAffinities');
  checks.resetWorks = await resetDisabled() === true && changed((await rules()).near, before.near) === '';
  await page.click(cell('near', 1));
  await page.evaluate(() => document.getElementById('btnSettings').click());
  checks.closesWithSettings = !(await pop()).visible;
  await page.evaluate(() => document.getElementById('btnSettings').click());

  // Every cell at 8 groups (the most) opens inside the window, including a short one.
  await page.evaluate(() => { window.__sim.state.groupCount = 8; window.__sim.newColony(); });
  checks.insideViewport = true;
  for (const [width, height] of [[1280, 800], [900, 560]]){
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(150);
    for (const band of ['near', 'far']) for (let i = 0; i < 64; i++){
      await page.click(cell(band, i));
      const p = await pop();
      if (!p.visible || !p.inside) checks.insideViewport = false;
      await page.keyboard.press('Escape');
    }
  }
  await page.evaluate(() => localStorage.removeItem('tidepool-settings-open'));
  return { pass: Object.values(checks).every(Boolean), checks, hoverTip, focusTip, opened, freshLen: fresh.near.length };
}

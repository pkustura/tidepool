async page => {
  // Run in a touch-emulated session: playwright-cli open --device="iPhone 15".
  // Pinches anywhere must never zoom the page itself (visualViewport.scale
  // stays 1), while the open controls sheet can still be scrolled by touch.
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim && window.__sim.engine);
  await page.evaluate(() => window.__sim.ready);   // wait for startup auto-size
  const cdp = await page.context().newCDPSession(page);
  const center = (sel) => page.evaluate((s) => {
    const r = document.querySelector(s).getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, sel);
  const scale = () => page.evaluate(() => window.visualViewport ? window.visualViewport.scale : 1);
  const pinch = async (p) => {
    await cdp.send('Input.synthesizePinchGesture', { x: p.x, y: p.y, scaleFactor: 2.5, gestureSourceType: 'touch' });
    await page.waitForTimeout(300);
    return scale();
  };

  const onTitle = await pinch(await center('.tag'));
  const onCanvas = await pinch(await center('#canvasLayer'));

  // Open the sheet on its longest tab: Species at 8 groups (the most), all unfolded.
  await page.evaluate(() => { window.__sim.state.groupCount = 8; window.__sim.newColony(); });
  await page.click('#btnSettings');
  await page.click('#sectionTabs [data-tab="species"]');
  await page.evaluate(() => {
    for (const b of document.querySelectorAll('.section[data-section="species"] .tp-fldv_b')){
      if (!b.closest('.tp-fldv').classList.contains('tp-fldv-expanded')) b.click();
    }
  });
  await page.waitForTimeout(300);
  const col = await center('.section[data-section="species"]');
  const onSheet = await pinch(col);
  await page.evaluate(() => { document.querySelector('.section[data-section="species"]').scrollTop = 0; });
  // If the page itself got zoomed above, this position can fall outside the
  // viewport; report that as a failed scroll rather than throwing.
  try {
    await cdp.send('Input.synthesizeScrollGesture', { x: col.x, y: col.y, yDistance: -200, gestureSourceType: 'touch' });
  } catch {}
  await page.waitForTimeout(300);
  const sheetScrollTop = await page.evaluate(() => document.querySelector('.section[data-section="species"]').scrollTop);

  const checks = {
    titleNoZoom: onTitle === 1,
    canvasNoZoom: onCanvas === 1,
    sheetNoZoom: onSheet === 1,
    sheetScrolls: sheetScrollTop > 0
  };
  return { pass: Object.values(checks).every(Boolean), checks, onTitle, onCanvas, onSheet, sheetScrollTop };
}

async page => {
  // Default theme is dark, the panel's Theme dropdown switches it (and the
  // trail wash follows), and the choice survives a reload.
  const url = 'http://localhost:8934/index.html';
  await page.goto(url);
  await page.evaluate(() => { try { localStorage.removeItem('tidepool-theme'); } catch {} });
  await page.goto(url);
  await page.waitForFunction(() => window.__sim && window.__sim.engine);
  await page.evaluate(() => window.__sim.ready);   // wait for startup auto-size

  const read = () => page.evaluate(async () => ({
    attr: document.documentElement.getAttribute('data-theme'),
    stateTheme: window.__sim.state.theme,
    bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim().toLowerCase(),
    saved: (() => { try { return localStorage.getItem('tidepool-theme'); } catch { return null; } })(),
    n: (await window.__sim.particles()).n
  }));
  // The Theme control is the Tweakpane select whose options include "System".
  const pick = (value) => page.evaluate((v) => {
    const sel = [...document.querySelectorAll('#controls select')]
      .find(s => [...s.options].some(o => o.textContent === 'System'));
    sel.value = [...sel.options].find(o => o.textContent.toLowerCase() === v).value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);

  const initial = await read();
  await pick('light');
  await page.waitForTimeout(200);
  const light = await read();
  await page.goto(url);
  await page.waitForFunction(() => window.__sim && window.__sim.engine);
  await page.evaluate(() => window.__sim.ready);   // wait for startup auto-size
  const reloaded = await read();
  await pick('dark');
  await page.waitForTimeout(200);
  const back = await read();

  const checks = {
    defaultDark: initial.attr === 'dark' && initial.stateTheme === 'dark' && initial.bg === '#071615',
    lightApplied: light.attr === 'light' && light.bg === '#edf1ea' && light.saved === 'light',
    persisted: reloaded.attr === 'light' && reloaded.stateTheme === 'light',
    backToDark: back.attr === 'dark' && back.saved === 'dark'
  };
  return { pass: Object.values(checks).every(Boolean), checks, initial, light, reloaded };
}

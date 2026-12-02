async page => {
  // "Randomize motion" must pick a space that suits the current population:
  // never more than about twice the target density, within the slider's
  // 600-40,000 range. (It used to pick 600-6,000 regardless, which at 1M
  // particles could hang the GPU.)
  //   playwright-cli run-code --filename=tests/randomize.js
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim);
  await page.evaluate(() => window.__sim.ready);
  await page.evaluate(() => { window.__sim.state.paused = true; window.__sim.state.population = 1000000; });
  await page.evaluate(() => { if (!document.body.classList.contains('settings-open')) document.getElementById('btnSettings').click(); });
  const spaces = [];
  for (let i = 0; i < 12; i++){
    await page.locator('button', { hasText: 'Randomize motion' }).click();
    spaces.push(await page.evaluate(() => window.__sim.state.spaceSize));
  }
  const TARGET = 0.003125;
  const worst = Math.max(...spaces.map(s => 1000000 / (s * s))) / TARGET;
  return {
    pass: spaces.every(s => s >= 600 && s <= 40000) && worst <= 2.1,
    worstDensityVsTarget: +worst.toFixed(2), spaces
  };
}

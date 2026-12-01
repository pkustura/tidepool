async page => {
  // Affinity edits belong to the colony: they act at once on both engines,
  // survive history steps and share links, and can be reset to the colony's
  // originals (for a shared colony, the values in its link).
  //   playwright-cli run-code --filename=tests/affinity-recipes.js
  const url = 'http://localhost:8934/index.html';
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(url);
  await page.waitForFunction(() => window.__sim);
  await page.evaluate(() => window.__sim.ready);
  if (!(await page.evaluate(() => !!window.__sim.resetAffinities))) return { pass: false, why: '__sim.resetAffinities missing' };

  const out = await page.evaluate(async () => {
    const s = window.__sim, checks = {};
    const bits = (a) => Array.from(new Uint32Array(Float32Array.from(a).buffer)).join(',');
    s.state.paused = true;
    s.state.groupCount = 3; s.newColony();
    const index = s.history.currentIndex();
    const original = { near: bits(s.rules.near), far: bits(s.rules.far) };
    checks.cleanAtFirst = s.affinitiesEdited() === false;

    s.rules.near[1] = 0.37;
    const edited = { near: bits(s.rules.near), far: bits(s.rules.far) };
    checks.editedDetected = s.affinitiesEdited() === true;

    // Groups writes the next colony's count into state before the old
    // colony is saved; the saved matrices must still be the old ones.
    s.state.groupCount = 5; s.newColony();
    const old = s.history.entries()[index];
    checks.entryKeepsMatrices = old.groupCount === 3 && old.near.length === 9 && old.far.length === 9
      && old.near[1] === Math.fround(0.37) && bits(old.near) === edited.near;
    checks.newColonyClean = s.affinitiesEdited() === false && s.rules.near.length === 25;
    s.goTo(index);
    checks.survivesHistory = bits(s.rules.near) === edited.near && bits(s.rules.far) === edited.far;
    checks.stillResettable = s.affinitiesEdited() === true;

    s.resetAffinities();
    checks.resetExact = bits(s.rules.near) === original.near && bits(s.rules.far) === original.far
      && s.affinitiesEdited() === false;
    // Resetting must not hand out the stored originals themselves.
    s.rules.far[2] = -0.5;
    s.resetAffinities();
    checks.originalsNotAliased = bits(s.rules.far) === original.far;

    // Live effect: same seeded particles, one edited cell, no reload.
    checks.live = {};
    for (const name of ['cpu', 'webgpu']){
      await s.setEngine(name);
      s.state.population = 4000; s.state.spaceSize = 1000; s.state.groupCount = 3;
      s.applyDynamics(); s.newColony();
      const run = async (edit) => {
        s.goTo(0); s.goTo(s.history.entries().length - 1);
        const orig = Math.random; let a = 12345;
        Math.random = () => (a = (a * 16807) % 2147483647) / 2147483647;
        s.reseed(); Math.random = orig;
        if (edit) s.rules.near[4] = s.rules.near[4] > 0 ? -1 : 1;
        s.stepN(10); await s.engine.flush();
        const p = await s.particles();
        let sum = 0; for (let i = 0; i < p.n; i++) sum += p.px[i] * 3 + p.py[i];
        return { n: p.n, sum };
      };
      const plain = await run(false), again = await run(false), changed = await run(true);
      checks.live[name] = plain.n === 4000 && changed.n === 4000
        && Math.abs(plain.sum - changed.sum) > 10 * Math.abs(plain.sum - again.sum) && plain.sum !== changed.sum;
    }
    checks.live = checks.live.cpu && checks.live.webgpu;

    // Mid-probe the engine runs on zeroed affinities. Leaving, sharing or
    // editing the colony then must use its real ones.
    await s.setEngine('webgpu');
    await s.ready;
    const probing = async () => {
      const run = s.autoSize({ force: true });
      for (let i = 0; i < 500 && !s.rules.near.every(v => v === 0); i++) await new Promise(r => setTimeout(r, 0));
      return { run, caught: s.rules.near.every(v => v === 0) };
    };
    s.state.groupCount = 3; s.newColony();
    const at = s.history.currentIndex(), real = bits(s.rules.near);
    const p1 = await probing();
    const cleanMid = s.affinitiesEdited() === false;
    s.newColony();
    await p1.run.catch(() => {});
    checks.probeNotSaved = p1.caught && cleanMid && bits(s.history.entries()[at].near) === real;
    const p2 = await probing();
    const cell = document.querySelector('button.cell[data-band="near"][data-index="1"]');
    cell.click();
    const slider = document.querySelector('#affinityPopover input');
    const shownMid = slider.value;
    slider.value = '0.25'; slider.dispatchEvent(new Event('input', { bubbles: true }));
    await p2.run.catch(() => {});
    checks.editMidProbeKept = p2.caught && Number(shownMid) !== 0 && s.rules.near[1] === Math.fround(0.25);

    // For the share check: an edited colony.
    s.state.groupCount = 3; s.newColony();
    s.rules.near[1] = 0.37;
    return { checks, wantShared: bits(s.rules.near) };
  });

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied = t; } }, configurable: true });
  });
  await page.evaluate(() => window.__sim.share());
  await page.waitForFunction(() => window.__copied, null, { timeout: 5000 });
  const link = await page.evaluate(() => window.__copied);
  await page.goto('about:blank');
  await page.goto(url + '#' + link.split('#')[1]);
  await page.waitForFunction(() => window.__sim);
  await page.evaluate(() => window.__sim.ready);
  const opened = await page.evaluate(() => {
    const s = window.__sim;
    const bits = (a) => Array.from(new Uint32Array(Float32Array.from(a).buffer)).join(',');
    s.state.paused = true;
    const asOpened = bits(s.rules.near), cleanOnOpen = s.affinitiesEdited() === false;
    s.rules.near[2] = -0.9;
    const dirty = s.affinitiesEdited();
    s.resetAffinities();
    return { asOpened, cleanOnOpen, dirty, afterReset: bits(s.rules.near) };
  });
  const checks = {
    ...out.checks,
    sharedHasEdit: opened.asOpened === out.wantShared,
    linkIsBaseline: opened.cleanOnOpen && opened.dirty && opened.afterReset === opened.asOpened
  };
  return { pass: Object.values(checks).every(Boolean), checks };
}

async page => {
  // Share links: a recipe round-trips through the #c= code bit for bit; bad
  // codes are rejected; the Share link button copies a link that reproduces
  // the current colony (tweaks included); opening a link restores its rules
  // at the sharer's density with this device's population; pasting a link
  // into an open tab loads it; a CPU-only device clamps but keeps density.
  //   playwright-cli run-code --filename=tests/share.js
  const url = 'http://localhost:8934/index.html';
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    window.__copied = null;
    try { Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }); } catch {}
    const clip = { writeText: async (t) => { window.__copied = t; } };
    try { Object.defineProperty(navigator, 'clipboard', { value: clip, configurable: true }); } catch {}
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__sim);
  await page.evaluate(() => window.__sim.ready);   // wait for startup auto-size

  // Codec checks run in the page against the real module.
  const codec = await page.evaluate(async () => {
    let mod;
    try { mod = await import('/js/share.js'); } catch (e) { return { error: e.message }; }
    const { encodeRecipe, decodeRecipe } = mod;
    let seed = 7;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const recipeWith = (g, specimenNo) => ({
      specimenNo, ruleMode: 'bonded', groupCount: g,
      near: Float32Array.from({ length: g * g }, () => rand() * 2 - 1),
      far: Float32Array.from({ length: g * g }, () => rand() * 2 - 1),
      mass: Float32Array.from({ length: g }, () => 0.5 + rand() * 1.7),
      weight: Float32Array.from({ length: g }, () => 0.3 + rand() * 2.7),
      population: 123000, spaceSize: 6200, reach: 40, momentum: Math.fround(0.83)
    });
    const bits = (a) => Array.from(new Uint32Array(Float32Array.from(a).buffer)).join(',');
    const same = (a, b) => !!b && ['specimenNo', 'ruleMode', 'groupCount', 'population', 'spaceSize', 'reach', 'momentum'].every(k => a[k] === b[k])
      && ['near', 'far', 'mass', 'weight'].every(k => bits(a[k]) === bits(b[k]));
    const r1 = recipeWith(1, 5), r6 = recipeWith(6, 9);
    const c6 = encodeRecipe(r6);
    // Rebuild a code with a different version byte and a valid checksum, so
    // the version check itself is what rejects it.
    const b64 = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
    const fnv = (u8) => { let h = 0x811c9dc5; for (const x of u8){ h ^= x; h = Math.imul(h, 0x01000193) >>> 0; } return h >>> 0; };
    const raw = unb64(c6);
    const body = raw.slice(0, raw.length - 4); body[0] = 2;
    const v2 = new Uint8Array(body.length + 4); v2.set(body);
    new DataView(v2.buffer).setUint32(body.length, fnv(body), true);
    const flipAt = Math.floor(c6.length / 2);
    const flipped = c6.slice(0, flipAt) + (c6[flipAt] === 'A' ? 'B' : 'A') + c6.slice(flipAt + 1);
    // 8 groups is the most; a well-formed, checksummed 9-group code is refused.
    const r8 = recipeWith(8, 11), r9 = recipeWith(9, 12);
    const shared3 = recipeWith(3, 42), shared6 = recipeWith(6, 77);
    return {
      roundTrip1: same(r1, decodeRecipe(encodeRecipe(r1))),
      roundTrip6: same(r6, decodeRecipe(c6)),
      codeLength6: c6.length,
      roundTrip8: same(r8, decodeRecipe(encodeRecipe(r8))),
      rejects9: decodeRecipe(encodeRecipe(r9)) === null,
      rejects: ['', 'xyz', c6.slice(0, -4), flipped, b64(v2)].map(c => decodeRecipe(c) === null),
      // Crafted but well-formed links with values the app never generates.
      rejectsCrafted: [
        { ...recipeWith(2, 3), mass: Float32Array.of(1e-30, 1) },
        { ...recipeWith(2, 3), near: Float32Array.of(1.5, 0, 0, 0) },
        { ...recipeWith(2, 3), weight: Float32Array.of(1, -5) }
      ].map(r => decodeRecipe(encodeRecipe(r)) === null),
      acceptsBounds: decodeRecipe(encodeRecipe({ ...recipeWith(2, 3),
        mass: Float32Array.of(0.5, 2.2), weight: Float32Array.of(0.3, 3),
        near: Float32Array.of(-1, 1, -1, 1), far: Float32Array.of(1, -1, 1, -1) })) !== null,
      code3: encodeRecipe(shared3), code6: encodeRecipe(shared6),
      shared3: { near: bits(shared3.near), far: bits(shared3.far), density: 123000 / (6200 * 6200) }
    };
  });
  if (codec.error) return { pass: false, why: 'import failed: ' + codec.error };

  // Share link button: copies a link for the current colony, tweaks included.
  await page.evaluate(() => { window.__sim.state.momentum = 0.9; });
  await page.locator('#btnShare').click();
  await page.waitForFunction(() => window.__copied, null, { timeout: 5000 });
  const shared = await page.evaluate(async () => {
    const { decodeRecipe } = await import('/js/share.js');
    const code = new URL(window.__copied).hash.replace(/^#c=/, '');
    const r = decodeRecipe(code);
    const bits = (a) => Array.from(new Uint32Array(Float32Array.from(a).buffer)).join(',');
    const s = window.__sim;
    const label = document.getElementById('btnShare').textContent === 'Copied';
    return { ok: !!r && bits(r.near) === bits(s.rules.near) && bits(r.mass) === bits(s.rules.mass)
      && r.groupCount === s.state.groupCount && r.momentum === Math.fround(0.9),
      copiedLabel: !!label, link: window.__copied.slice(0, 60) };
  });

  // Opening a link. Leave the page first: going to the same URL with only a
  // new hash is an in-page hash change, not a fresh load.
  await page.goto('about:blank');
  await page.goto(url + '#c=' + codec.code3);
  await page.waitForFunction(() => window.__sim);
  await page.evaluate(() => window.__sim.ready);
  const opened = await page.evaluate(() => {
    const s = window.__sim;
    const bits = (a) => Array.from(new Uint32Array(Float32Array.from(a).buffer)).join(',');
    const h = s.history.entries();
    return { near: bits(s.rules.near), far: bits(s.rules.far), groupCount: s.state.groupCount,
      shown: document.getElementById('specimenNo').textContent, first: h[0].specimenNo, count: h.length,
      density: s.state.population / (s.state.spaceSize * s.state.spaceSize), population: s.state.population,
      hash: location.hash };
  });

  // Pasting another link into the open tab.
  await page.evaluate((c) => { location.hash = '#c=' + c; }, codec.code6);
  await page.waitForFunction(() => document.getElementById('specimenNo').textContent === '0077', null, { timeout: 10000 }).catch(() => {});
  const pasted = await page.evaluate(() => ({ groupCount: window.__sim.state.groupCount, count: window.__sim.history.entries().length,
    current: window.__sim.history.currentIndex(), shown: document.getElementById('specimenNo').textContent }));

  // Re-pasting the first link loads it again, and the dropdown keeps both
  // entries even though their labels are the same colony.
  await page.evaluate((c) => { location.hash = '#c=' + c; }, codec.code3);
  await page.waitForFunction(() => document.getElementById('specimenNo').textContent === '0042', null, { timeout: 10000 }).catch(() => {});
  const repasted = await page.evaluate(() => {
    const list = [...document.querySelectorAll('#controls select')].find(sel => [...sel.options].some(o => o.textContent.includes('No. ')));
    const texts = list ? [...list.options].map(o => o.textContent) : [];
    return { count: window.__sim.history.entries().length, options: texts.length, unique: new Set(texts).size, texts };
  });

  // A CPU-only device.
  const p2 = await page.context().newPage();
  await p2.addInitScript(() => Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined }));
  await p2.setViewportSize({ width: 1280, height: 800 });
  await p2.goto(url + '#c=' + codec.code3);
  await p2.waitForFunction(() => window.__sim);
  await p2.evaluate(() => window.__sim.ready);
  const cpu = await p2.evaluate(() => ({ engine: window.__sim.engine.name, population: window.__sim.state.population,
    density: window.__sim.state.population / (window.__sim.state.spaceSize ** 2), shown: document.getElementById('specimenNo').textContent }));
  await p2.close();

  const near5 = (d) => Math.abs(d - codec.shared3.density) / codec.shared3.density < 0.05;
  const checks = {
    roundTrip1: codec.roundTrip1, roundTrip6: codec.roundTrip6,
    roundTrip8: codec.roundTrip8, rejects9: codec.rejects9,
    rejectsBadCodes: codec.rejects.every(Boolean),
    shareButton: shared.ok, copiedLabel: shared.copiedLabel,
    openedRules: opened.near === codec.shared3.near && opened.far === codec.shared3.far && opened.groupCount === 3,
    openedSpecimen: opened.shown === '0042' && opened.first === 42 && opened.count === 1,
    openedDensity: near5(opened.density),
    pastedLoads: pasted.shown === '0077' && pasted.groupCount === 6 && pasted.count === 2 && pasted.current === 1,
    rejectsCrafted: codec.rejectsCrafted.every(Boolean), acceptsBounds: codec.acceptsBounds,
    hashCleared: opened.hash === '',
    repasteLoads: repasted.count === 3,
    dropdownKeepsAll: repasted.options === 3 && repasted.unique === 3,
    cpuClamped: cpu.engine === 'cpu' && cpu.population <= 50000 && cpu.shown === '0042',
    cpuDensity: near5(cpu.density)
  };
  return { pass: Object.values(checks).every(Boolean), checks, repasted, codeLength6: codec.codeLength6, rejects: codec.rejects, shared, opened, pasted, cpu };
}

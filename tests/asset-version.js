async page => {
  // Scripts are versioned with the page, so a browser can never pair a new
  // index.html with scripts cached from the previous deploy. Run
  // `node stamp.js` after changing anything in js/ if this fails.
  //   playwright-cli run-code --filename=tests/asset-version.js
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim);
  const r = await page.evaluate(async () => {
    const loaded = performance.getEntriesByType('resource').map(e => new URL(e.name))
      .filter(u => u.origin === location.origin && u.pathname.startsWith('/js/'));
    const versions = new Set(loaded.map(u => u.searchParams.get('v')));
    const files = [...new Set(loaded.map(u => u.pathname))].sort();
    let text = '';
    for (const f of files) text += await (await fetch(f, { cache: 'no-store' })).text();
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    const hash = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 10);
    const arrows = ['btnPrev', 'btnNext'].map(id => document.getElementById(id));
    return { files, versions: [...versions], hash,
      noEmojiArrows: arrows.every(b => b.querySelector('svg') && !/[◀▶]/.test(b.textContent)) };
  });
  const checks = {
    allVersioned: r.files.length >= 10 && r.versions.length === 1 && r.versions[0] !== null,
    versionCurrent: r.versions[0] === r.hash,
    noEmojiArrows: r.noEmojiArrows
  };
  return { pass: Object.values(checks).every(Boolean), checks, ...r };
}

async page => {
  // Cloudflare Web Analytics loads only on the live site (pkustura.github.io),
  // so local development and these tests never count as visits.
  //   playwright-cli run-code --filename=tests/analytics.js
  const requests = [];
  page.on('request', (r) => { if (r.url().includes('cloudflareinsights')) requests.push(r.url()); });
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim);
  await page.evaluate(() => window.__sim.ready);   // wait for startup auto-size
  const html = await page.evaluate(() => document.documentElement.outerHTML);
  const scripts = await page.evaluate(() => [...document.querySelectorAll('script[src*="cloudflareinsights"]')].length);
  const checks = {
    snippetPresent: html.includes('2189096aa7074699adb418adef2a6d1f') && html.includes("location.hostname === 'pkustura.github.io'"),
    notLoadedLocally: scripts === 0 && requests.length === 0
  };
  return { pass: Object.values(checks).every(Boolean), checks, scripts, requests };
}

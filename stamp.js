// Stamps index.html with a version for the scripts: a hash of every module
// reachable from js/main.js, added to each one's URL. There is no build step,
// and GitHub Pages lets browsers reuse a script for 10 minutes, so without
// this a deploy can pair a new page with old scripts and crash at startup.
//
// Run `node stamp.js` after changing anything in js/ (tests/asset-version.js
// fails if it wasn't).
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const root = __dirname;

const files = new Set();
(function walk(file){
  if (files.has(file)) return;
  files.add(file);
  const src = fs.readFileSync(path.join(root, file), 'utf8');
  for (const m of src.matchAll(/from '(\.\/[^']+)'/g)) walk(path.posix.join(path.posix.dirname(file), m[1]));
})('js/main.js');

const list = [...files].sort();
const v = crypto.createHash('sha256')
  .update(list.map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('')).digest('hex').slice(0, 10);

const imports = list.filter(f => f !== 'js/main.js').map(f => `    "./${f}": "./${f}?v=${v}"`).join(',\n');
const block = `<!-- stamp:start (written by stamp.js) -->
<script type="importmap">
{
  "imports": {
${imports}
  }
}
</script>
<script type="module" src="js/main.js?v=${v}"></script>
<!-- stamp:end -->`;

const page = path.join(root, 'index.html');
const html = fs.readFileSync(page, 'utf8');
const marker = /<!-- stamp:start[\s\S]*?<!-- stamp:end -->/;
if (!marker.test(html)) throw new Error('stamp markers missing from index.html');
fs.writeFileSync(page, html.replace(marker, block));
console.log(`stamped ${list.length} modules: ${v}`);

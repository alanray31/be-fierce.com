// Copies the production build (web/dist) into site/ and keeps deploy.json in step.
//
// web/generated.json lists every file this script owns in site/. Those files are
// replaced on each run; every other file in site/ (the NFL Predictor, classic Polly,
// photos, Error.html) is never touched. deploy.json entries for generated files are
// rewritten; all other entries are kept exactly as they are.
//
// Run from web/: npm run build:site   (CI fails if the result differs from Git)
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(web, '..');
const site = join(root, 'site');
const dist = join(web, 'dist');
const listPath = join(web, 'generated.json');
const manifestPath = join(root, 'deploy.json');

if (!existsSync(join(dist, 'index.html'))) throw new Error('web/dist is missing. Run npm run build first.');

const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : [relative(dist, p).split('\\').join('/')];
}).sort();

const previous = existsSync(listPath) ? JSON.parse(readFileSync(listPath, 'utf8')) : ['index.html'];
const files = walk(dist);

// Files owned by the NFL Predictor or other hand-written pages must never be overwritten.
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const owned = new Set(previous);
const foreign = new Set(manifest.objects.filter((o) => !owned.has(o.file)).map((o) => o.file));
const clash = files.filter((f) => foreign.has(f));
if (clash.length) throw new Error(`build would overwrite files it does not own: ${clash.join(', ')}`);

// 1. Remove the previous build from site/.
for (const f of previous) {
  const p = join(site, f);
  if (existsSync(p)) rmSync(p);
  let d = dirname(p);
  while (d.startsWith(site) && d !== site && existsSync(d) && readdirSync(d).length === 0) { rmdirSync(d); d = dirname(d); }
}
// 2. Copy the new build in.
for (const f of files) cpSync(join(dist, f), join(site, f));

// 3. Rewrite the generated entries in deploy.json.
const typeFor = (f) => ({
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'application/javascript; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', woff2: 'font/woff2', woff: 'font/woff', xml: 'application/xml', txt: 'text/plain; charset=utf-8',
}[f.split('.').pop()] ?? 'application/octet-stream');
const cacheFor = (f) => (f.startsWith('static/') ? 'public, max-age=31536000, immutable' : f.endsWith('.html') ? 'public, max-age=60' : 'public, max-age=3600');

const generated = [];
for (const f of files) {
  generated.push({ key: f, file: f, content_type: typeFor(f), cache_control: cacheFor(f) });
  // Folder pages: CloudFront has no index rewrite, so "about/" and "about" are objects too,
  // the same way /nfl and /nfl/ already work.
  if (f.endsWith('/index.html')) {
    const dir = f.slice(0, -'index.html'.length);
    generated.push({ key: dir, file: f, content_type: typeFor(f), cache_control: cacheFor(f) });
    generated.push({ key: dir.slice(0, -1), file: f, content_type: typeFor(f), cache_control: cacheFor(f) });
  }
}
const kept = manifest.objects.filter((o) => !owned.has(o.file));
manifest.objects = [...kept, ...generated].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

const smoke = [
  { url: 'https://be-fierce.com/fierce-polly/', contains: 'keytouch.me/polly/' },
  { url: 'https://be-fierce.com/about/', contains: 'befiercesports@gmail.com' },
  { url: 'https://be-fierce.com/privacy/', contains: 'local storage' },
];
for (const t of smoke) if (!manifest.smoke_tests.some((s) => s.url === t.url)) manifest.smoke_tests.push(t);

writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
writeFileSync(listPath, `${JSON.stringify(files, null, 2)}\n`);
console.log(`site/: ${files.length} generated files; deploy.json: ${manifest.objects.length} objects`);

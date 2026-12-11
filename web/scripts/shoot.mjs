// Takes review screenshots of the built site served by `vite preview`.
// The NFL feed is replaced with tests/fixtures/data.json (test data only), and photos
// that live in the production bucket are stubbed, since this sandbox can't reach the live site.
// Usage: node scripts/shoot.mjs <url-path> <outfile> [width] [height] [fullPage]
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';

const [path = '/', out = 'shot.png', w = '1440', h = '900', full = 'false'] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: Number(w), height: Number(h) }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.route('**/nfl/data.json', (r) => r.fulfill({ contentType: 'application/json', body: readFileSync('tests/fixtures/data.json') }));
await page.route('**/assets/*.jpeg', (r) => r.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="800"><rect width="100%" height="100%" fill="#2a2a33"/><text x="50%" y="50%" fill="#888" font-size="28" text-anchor="middle">photo (live site)</text></svg>' }));
await page.goto(`http://localhost:4173${path}`, { waitUntil: 'networkidle' });
await page.waitForTimeout(Number(process.env.WAIT || 1800));
if (full === 'true') await page.evaluate(() => document.querySelectorAll('[data-reveal]').forEach((e) => e.classList.add('is-in')));
if (process.env.SCROLL) { await page.evaluate((y) => window.scrollTo(0, Number(y)), process.env.SCROLL); await page.waitForTimeout(1200); }
await page.screenshot({ path: out, fullPage: full === 'true' });
console.log(JSON.stringify({ out, errors }));
await browser.close();

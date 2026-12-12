import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

// nfl/data.json is live data written by the Lambda and is not in the repository;
// serve a clearly labelled test fixture so the pages can be checked offline. The fixture
// holds only what the homepage reads; the NFL app has its own Python tests.
// Kickoffs are moved relative to now, so the fixture never goes stale.
const freshFeed = () => {
  const d = JSON.parse(readFileSync('tests/fixtures/data.json', 'utf8'));
  d.generated_at = new Date(Date.now() - 40 * 60000).toISOString();
  d.upcoming.forEach((g: { kickoff: string }, i: number) => { g.kickoff = new Date(Date.now() + (20 + i * 30) * 3600000).toISOString(); });
  return JSON.stringify(d);
};

test.beforeEach(async ({ page }) => {
  await page.route('**/nfl/data.json', (r) => r.fulfill({ contentType: 'application/json', body: freshFeed() }));
});

const collectErrors = (page: import('@playwright/test').Page) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  return errors;
};

for (const path of ['/', '/about/', '/privacy/', '/accessibility/']) {
  test(`${path} loads without errors or horizontal overflow`, async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(path, { waitUntil: 'networkidle' });
    expect(await page.title()).toMatch(/Fierce/);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    expect(await page.locator('h1, h2').count()).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });
}

test('/fierce-polly/ redirects to Polly & Piper on Keytouch', async ({ page }) => {
  await page.route('https://keytouch.me/**', (r) => r.fulfill({ contentType: 'text/html', body: '<title>Polly &amp; Piper</title><h1>Keytouch</h1>' }));
  await page.goto('/fierce-polly/');
  await page.waitForURL('https://keytouch.me/polly/');
});

test('homepage never loads the 3D engine', async ({ page }) => {
  const scripts: string[] = [];
  page.on('request', (r) => { if (r.resourceType() === 'script') scripts.push(r.url()); });
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.mouse.wheel(0, 4000);
  await page.waitForTimeout(800);
  expect(scripts.some((s) => /three-/.test(s))).toBe(false);
});

test('homepage shows live matchups from the feed', async ({ page }) => {
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.locator('#nfl').scrollIntoViewIfNeeded();
  await expect(page.locator('.match')).toHaveCount(3);
  await expect(page.locator('[data-nfl-meta]')).toContainText('Week 14');
  await expect(page.locator('.match').first()).toContainText('MIN');
});

test('homepage handles a missing feed gracefully', async ({ page }) => {
  await page.unroute('**/nfl/data.json');
  await page.route('**/nfl/data.json', (r) => r.fulfill({ status: 503, body: 'down' }));
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.locator('#nfl').scrollIntoViewIfNeeded();
  await expect(page.locator('.nfl-error')).toBeVisible();
});

test('every internal link on the new pages resolves in site/', async ({ page }) => {
  const seen = new Set<string>();
  for (const path of ['/', '/about/', '/privacy/', '/accessibility/']) {
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    const hrefs = await page.$$eval('a[href^="/"]', (as) => as.map((a) => a.getAttribute('href')!.split('#')[0]).filter(Boolean));
    hrefs.forEach((h) => seen.add(h));
  }
  for (const h of seen) expect((await page.request.get(h)).status(), h).toBe(200);
});

test('keyboard users can reach the main actions', async ({ page }, info) => {
  test.skip(info.project.name === 'mobile');
  await page.goto('/');
  await page.keyboard.press('Tab');
  await expect(page.locator('.skip')).toBeFocused();
  const seen = new Set<string>();
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press('Tab');
    seen.add((await page.evaluate(() => (document.activeElement as HTMLElement)?.textContent?.trim() ?? '')) || '');
  }
  expect([...seen].some((t) => t.includes('Explore NFL Predictor'))).toBe(true);
  expect([...seen].some((t) => t.includes('Play Polly & Piper'))).toBe(true);
});

test('mobile menu opens and closes', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile');
  await page.goto('/');
  const toggle = page.locator('.nav-toggle');
  await toggle.click();
  await expect(page.locator('#nav-links')).toHaveClass(/is-open/);
  await expect(page.getByRole('link', { name: 'NFL Predictor' }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#nav-links')).not.toHaveClass(/is-open/);
});

test('reduced motion turns off the particle animation loop', async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.route('**/nfl/data.json', (r) => r.fulfill({ contentType: 'application/json', body: freshFeed() }));
  await page.goto('/', { waitUntil: 'networkidle' });
  const opacity = await page.locator('[data-reveal]').first().evaluate((el) => getComputedStyle(el).opacity);
  expect(opacity).toBe('1');
  const frames = await page.evaluate(() => new Promise<number>((res) => {
    let n = 0; const orig = window.requestAnimationFrame;
    window.requestAnimationFrame = (cb) => { n++; return orig(cb); };
    setTimeout(() => res(n), 1000);
  }));
  expect(frames).toBeLessThan(5);
  await ctx.close();
});

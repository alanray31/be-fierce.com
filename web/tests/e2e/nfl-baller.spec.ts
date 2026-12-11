import { expect, test, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

// NFL Predictor (section drop-down, Beat the model, Fierce Baller at the bottom) and the
// Fierce Baller game itself, on keyboard and touch. nfl-full.json is a trimmed copy of the
// live feed, used only for tests.
// Upcoming kickoffs are moved relative to now so the fixture never goes stale.
const feedNow = () => {
  const d = JSON.parse(readFileSync('tests/fixtures/nfl-full.json', 'utf8'));
  d.upcoming.forEach((g: { kickoff: string }, i: number) => { g.kickoff = new Date(Date.now() + (30 + i * 24) * 3600000).toISOString(); });
  return JSON.stringify(d);
};

async function nfl(page: Page, hash = '') {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.route('**/nfl/data.json', (r) => r.fulfill({ contentType: 'application/json', body: feedNow() }));
  await page.goto(`/nfl/${hash}`, { waitUntil: 'networkidle' });
  return errors;
}

interface Baller { state: string; side: string; active: boolean; me: { x: number; y: number } | null; carrier: { x: number; y: number } | null }
const baller = (page: Page) => page.evaluate(() => {
  const g = (window as unknown as { FB: { _game: Baller } }).FB._game;
  const p = g.carrier || g.me;
  return { state: g.state, side: g.side, active: g.active, x: p ? p.x : null, y: p ? p.y : null };
});

test('predictor shows one section group at a time and switches with the drop-down or chips', async ({ page }, info) => {
  const errors = await nfl(page);
  await expect(page.locator('.view-group.is-on')).toHaveCount(1);
  await expect(page.locator('.view-group.is-on')).toHaveAttribute('data-group', 'picks');
  await expect(page.locator('#matchups')).toBeVisible();
  await expect(page.locator('#standings')).toBeHidden();
  if (info.project.name === 'mobile') await page.selectOption('#view-pick', 'teams');
  else await page.click('.view-chips [data-view="teams"]');
  await expect(page.locator('#standings')).toBeVisible();
  await expect(page.locator('#matchups')).toBeHidden();
  // The choice is remembered on reload.
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.locator('#standings')).toBeVisible();
  expect(errors).toEqual([]);
});

test('menu links open the group that holds the section', async ({ page }) => {
  await nfl(page, '#record');
  await expect(page.locator('#record')).toBeVisible();
  await expect(page.locator('.view-group.is-on')).toHaveAttribute('data-group', 'scorecard');
});

test('QB scenarios fold into a drop-down inside each card', async ({ page }) => {
  await nfl(page);
  const scn = page.locator('details.scn').first();
  await expect(scn).toBeVisible();
  expect(await scn.evaluate((d) => (d as HTMLDetailsElement).open)).toBe(false);
  await scn.locator('summary').click();
  expect(await scn.evaluate((d) => (d as HTMLDetailsElement).open)).toBe(true);
});

test('Beat the model: pick, see the model call, change your mind', async ({ page }) => {
  await nfl(page, '#pickem');
  const first = page.locator('.pk-team').first();
  await first.click();
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.pk-model').first()).toContainText('Model:');
  await expect(page.locator('#pickem-score')).toContainText('1 pick');
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.locator('.pk-team').first()).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.pk-team').first().click();
  await expect(page.locator('.pk-team').first()).toHaveAttribute('aria-pressed', 'false');
});

test('next kickoff countdown shows', async ({ page }) => {
  await nfl(page);
  await expect(page.locator('#kickoff')).toBeVisible();
  await expect(page.locator('#kickoff-clock')).toHaveText(/\d+(d|h| min)/);
});

test('Fierce Baller loads at the bottom of the predictor', async ({ page }) => {
  await nfl(page, '#play');
  await expect(page.locator('#play-h')).toBeVisible();
  await page.click('#play-start');
  const frame = page.frameLocator('iframe.play-iframe');
  await expect(frame.locator('#field')).toBeVisible({ timeout: 15000 });
  await expect(frame.locator('#overlay')).toContainText(/FIERCE/);
});

test('Fierce Baller plays with the keyboard', async ({ page }, info) => {
  test.skip(info.project.name === 'mobile');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/app/#play', { waitUntil: 'networkidle' });
  await expect(page.locator('#overlay')).toContainText('PLAY PRACTICE');
  // Enter picks the highlighted choice: practice, then the how-to-play card, then the play.
  for (let i = 0; i < 6 && (await baller(page)).state !== 'live'; i++) {
    await page.keyboard.press('Enter');
    await page.waitForTimeout(900);
  }
  await expect.poll(async () => (await baller(page)).state, { timeout: 8000 }).toBe('live');
  const before = await baller(page);
  await page.keyboard.down('ArrowLeft');
  await page.waitForTimeout(500);
  await page.keyboard.up('ArrowLeft');
  const after = await baller(page);
  expect(after.x).not.toBeNull();
  expect(Math.abs((after.x ?? 0) - (before.x ?? 0)) + Math.abs((after.y ?? 0) - (before.y ?? 0))).toBeGreaterThan(0.5);
  await page.keyboard.press('Space');
  expect(errors).toEqual([]);
});

test('Fierce Baller plays with touch: tap the menus, drag to move, page never scrolls', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile');
  await page.goto('/app/#play', { waitUntil: 'networkidle' });
  await page.tap('[data-practice]');
  const go = page.locator('#overlay [data-default]');
  for (let i = 0; i < 6 && (await baller(page)).state !== 'live'; i++) {
    if (await go.count()) await go.first().tap();
    await page.waitForTimeout(900);
  }
  await expect.poll(async () => (await baller(page)).state, { timeout: 8000 }).toBe('live');
  const box = (await page.locator('#stage').boundingBox())!;
  const before = await baller(page);
  const cdp = await page.context().newCDPSession(page);
  const x = box.x + box.width / 2, y = box.y + box.height * 0.7;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  for (let i = 1; i <= 10; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - i * 5, y, id: 1 }] });
  await page.waitForTimeout(600);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const after = await baller(page);
  expect(Math.abs((after.x ?? 0) - (before.x ?? 0)) + Math.abs((after.y ?? 0) - (before.y ?? 0))).toBeGreaterThan(0.5);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('Fierce Polly plays right on the homepage', async ({ page }) => {
  await page.route('**/nfl/data.json', (r) => r.fulfill({ contentType: 'application/json', body: readFileSync('tests/fixtures/data.json') }));
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.locator('[data-play-inline]').click();
  const frame = page.frameLocator('iframe.inline-game');
  await expect(frame.locator('[data-act="play"]:not([disabled])')).toBeVisible({ timeout: 30000 });
  // Embedded mode shows only the game.
  await expect(frame.locator('#game-info')).toBeHidden();
});

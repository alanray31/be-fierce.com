import { expect, test, Page } from '@playwright/test';

// Fierce Polly in a real browser (software WebGL). These checks drive the actual game.

interface Dbg { state: string; z: number; y: number; score: number; lives: number; coins: number; chunks: number; firstChunk: number; geometries: number; textures: number; pool: { created: number; free: number }; world: string; fps: number }
const dbg = (page: Page) => page.evaluate(() => (window as unknown as { __polly: { debug(): Dbg } }).__polly.debug());

async function open(page: Page, seed = 42) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`/fierce-polly/?test=1&seed=${seed}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-act="play"]:not([disabled])', { timeout: 30000 });
  return errors;
}

test('starts, moves forward with the keyboard, jumps and scores', async ({ page }, info) => {
  test.skip(info.project.name === 'mobile');
  const errors = await open(page);
  await page.click('[data-act="play"]');
  expect((await dbg(page)).state).toBe('playing');
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(1200);
  await page.keyboard.press('Space');
  const midAir = await dbg(page);
  await page.waitForTimeout(1500);
  await page.keyboard.up('KeyW');
  const d = await dbg(page);
  expect(d.z).toBeGreaterThan(8);
  expect(d.score).toBeGreaterThan(5);
  expect(midAir.y).toBeGreaterThanOrEqual(0);
  expect(errors).toEqual([]);
});

test('pause, resume and restart with confirmation', async ({ page }, info) => {
  test.skip(info.project.name === 'mobile');
  await open(page);
  await page.click('[data-act="play"]');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-screen="pause"]')).toBeVisible();
  expect((await dbg(page)).state).toBe('paused');
  await page.click('[data-screen="pause"] [data-act="restart"]');
  await expect(page.locator('[data-screen="confirm"]')).toBeVisible();
  await page.click('[data-act="cancel-restart"]');
  await expect(page.locator('[data-screen="pause"]')).toBeVisible();
  await page.click('[data-act="resume"]');
  expect((await dbg(page)).state).toBe('playing');
  // R needs a second press to restart
  await page.keyboard.down('KeyW'); await page.waitForTimeout(800); await page.keyboard.up('KeyW');
  const before = await dbg(page);
  await page.keyboard.press('KeyR');
  await page.waitForTimeout(250);
  expect((await dbg(page)).z).toBeCloseTo(before.z, 0);
  await expect(page.locator('[data-toast]')).toContainText('Press R again');
  await page.keyboard.press('KeyR');
  await expect.poll(async () => (await dbg(page)).z, { timeout: 3000 }).toBeLessThan(3);
});

test('touch controls appear and move Polly on a phone', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile');
  await open(page);
  await page.tap('[data-act="play"]');
  await expect(page.locator('[data-touch]')).toBeVisible();
  const zone = await page.locator('[data-stick-zone]').boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const x = zone!.x + zone!.width * 0.4, y = zone!.y + zone!.height * 0.6;
  // Two simultaneous touches: joystick held forward while tapping jump.
  const jump = await page.locator('[data-btn="jump"]').boundingBox();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - i * 8, id: 1 }] });
  await page.waitForTimeout(900);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y - 64, id: 1 }, { x: jump!.x + jump!.width / 2, y: jump!.y + jump!.height / 2, id: 2 }] });
  await page.waitForTimeout(80);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [{ x, y: y - 64, id: 1 }] });
  await page.waitForTimeout(700);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const d = await dbg(page);
  expect(d.z).toBeGreaterThan(4);
  // The page itself must not have scrolled during play.
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('long session: course streams through every world without unbounded growth', async ({ page }, info) => {
  test.skip(info.project.name === 'mobile');
  test.setTimeout(240_000);
  const errors = await open(page, 7);
  await page.click('[data-act="play"]');
  await page.evaluate(() => { const g = (window as unknown as { __polly: { game: { setGod(b: boolean): void } } }).__polly.game; g.setGod(true); });
  const samples: Dbg[] = [];
  const worlds = new Set<string>();
  for (let i = 0; i < 70; i++) {   // 70 chunks = 3.5 km, every world once
    await page.evaluate(() => (window as unknown as { __polly: { game: { skipAhead(n: number): void } } }).__polly.game.skipAhead(1));
    await page.waitForTimeout(60);
    const d = await dbg(page);
    worlds.add(d.world);
    samples.push(d);
  }
  const first = samples[10], last = samples[samples.length - 1];
  console.log('long session', JSON.stringify({ worlds: [...worlds], first: { g: first.geometries, pool: first.pool, chunks: first.chunks }, last: { g: last.geometries, pool: last.pool, chunks: last.chunks, z: last.z } }));
  expect(worlds.size).toBe(7);
  expect(last.chunks).toBeLessThanOrEqual(8);                 // window stays bounded
  expect(last.geometries).toBeLessThanOrEqual(first.geometries + 80); // new geometry only for new world types
  expect(last.pool.created).toBeLessThan(first.pool.created * 3);
  expect(last.textures).toBeLessThanOrEqual(first.textures + 2);
  expect(errors).toEqual([]);
});

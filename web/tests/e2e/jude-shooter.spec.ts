import { test, expect } from '@playwright/test';

// Jude Shooter (/jude-shooter/): the 1v1 soccer game that replaced Fierce Baller on the homepage.
interface Shooter { state: string; score: { J: number; C: number }; jude: { x: number; z: number }; ball: { owner: unknown } }

test('homepage links to Jude Shooter', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.eco-baller')).toHaveAttribute('href', '/jude-shooter/');
  await expect(page.locator('.eco-baller h3')).toHaveText('Jude Shooter');
});

test('Jude Shooter kicks off and plays with the keyboard', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/jude-shooter/');
  await expect(page.locator('#menu')).toBeVisible();
  await page.click('#play');
  await expect(page.locator('#menu')).toBeHidden();
  await expect.poll(() => page.evaluate(() => (window as unknown as { JudeShooter: { _game: Shooter } }).JudeShooter._game.state), { timeout: 5000 }).toBe('play');
  const before = await page.evaluate(() => (window as unknown as { JudeShooter: { _game: Shooter } }).JudeShooter._game.jude.z);
  await page.keyboard.down('ArrowUp');
  await page.waitForTimeout(900);
  await page.keyboard.up('ArrowUp');
  expect(await page.evaluate(() => (window as unknown as { JudeShooter: { _game: Shooter } }).JudeShooter._game.jude.z)).toBeGreaterThan(before + 2);
  expect(errors).toEqual([]);
});

test('Jude Shooter touch: drag moves Jude, buttons respond, page never scrolls', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'touch only');
  await page.goto('/jude-shooter/');
  await page.tap('#play');
  await expect.poll(() => page.evaluate(() => (window as unknown as { JudeShooter: { _game: Shooter } }).JudeShooter._game.state), { timeout: 5000 }).toBe('play');
  const cdp = await page.context().newCDPSession(page);
  const before = await page.evaluate(() => ({ ...(window as unknown as { JudeShooter: { _game: Shooter } }).JudeShooter._game.jude }));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 90, y: 600 }] });
  for (let i = 1; i <= 8; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 90, y: 600 - i * 7 }] });
    await page.waitForTimeout(30);
  }
  await page.waitForTimeout(700);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const after = await page.evaluate(() => ({ ...(window as unknown as { JudeShooter: { _game: Shooter } }).JudeShooter._game.jude }));
  expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeGreaterThan(2);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.tap('#btn-pass');
  await expect(page.locator('#btn-shoot')).toBeVisible();
});

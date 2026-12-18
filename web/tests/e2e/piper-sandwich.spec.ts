import { test, expect, type Page } from '@playwright/test';

// Piper Sandwich (/piper-sandwich/): brand page, recipe blog and the Piper Sandwich Shop.
// The shop API is mocked at https://api.test; the real one is a Lambda function URL (docs/piper-sandwich.md).
const API = 'https://api.test';
const LIVE = {
  sales_enabled: true,
  products: [
    { id: 'classic', status: 'active', price_cents: 650, stock: 5 },
    { id: 'strawberry', status: 'active', price_cents: 675, stock: 2 },
    { id: 'grape', status: 'active', price_cents: 700, stock: 0 },
    { id: 'two-pack', status: 'draft', price_cents: null, stock: 0 },
    { id: 'party-pack', status: 'draft', price_cents: null, stock: 0 },
  ],
};

function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  return errors;
}

async function noSideScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

async function withApi(page: Page, live = LIVE) {
  await page.addInitScript((api) => { (window as unknown as { PIPER_API_OVERRIDE: string }).PIPER_API_OVERRIDE = api; }, API);
  await page.route(`${API}/products`, (r) => r.fulfill({ json: live }));
}

test('Be Fierce navigation and homepage link to Piper Sandwich', async ({ page, isMobile }) => {
  await page.goto('/');
  await expect(page.locator('a.eco-card[href="/piper-sandwich/"] h3')).toHaveText('Piper Sandwich');
  if (isMobile) await page.click('.nav-toggle');
  await page.click('.nav-links a[href="/piper-sandwich/"]');
  await expect(page).toHaveURL(/\/piper-sandwich\/$/);
  await expect(page.locator('.tagline').first()).toHaveText('Made with love, one sandwich at a time.');
});

test('brand page renders without errors and keeps photo slots private', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/piper-sandwich/');
  await expect(page.locator('h1')).toContainText('Piper');
  await expect(page.locator('[data-photo-slot]')).toHaveCount(3);
  for (const src of await page.locator('img').evaluateAll((els) => els.map((e) => e.getAttribute('src')))) {
    expect(src).toMatch(/^\/piper-sandwich\/img\/[a-z0-9-]+\.svg$/);
  }
  await expect(page.locator('a[href="https://keytouch.me/"]')).toHaveCount(1);
  await noSideScroll(page);
  expect(errors).toEqual([]);
});

test('recipe has the six steps, allergens, FAQ and a working checklist', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/piper-sandwich/recipe/');
  await expect(page.locator('h1')).toHaveText('How to Make a Piper Sandwich');
  await expect(page.locator('.steps > li')).toHaveCount(6);
  await expect(page.locator('.steps h3').first()).toContainText('Wash your hands');
  await expect(page.locator('#allergens')).toContainText('peanuts');
  await expect(page.locator('table.vars tbody tr')).toHaveCount(8);
  await expect(page.locator('details.faq')).toHaveCount(5);
  await expect(page.locator('a[href="/piper-sandwich/shop/"]').first()).toBeVisible();

  const boxes = page.locator('[data-checklist] input');
  await expect(boxes).toHaveCount(5);
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await expect(page.locator('[data-progress-text]')).toHaveText('2 of 5 ready');
  await page.reload();
  await expect(page.locator('[data-progress-text]')).toHaveText('2 of 5 ready');
  for (let i = 2; i < 5; i += 1) await boxes.nth(i).check();
  await expect(page.locator('[data-progress-text]')).toContainText('Everything is ready');
  await page.click('[data-checklist-reset]');
  await expect(page.locator('[data-progress-text]')).toHaveText('0 of 5 ready');
  await noSideScroll(page);
  expect(errors).toEqual([]);
});

test('recipe print layout hides navigation and the gallery', async ({ page }) => {
  await page.goto('/piper-sandwich/recipe/');
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.ps-top')).toBeHidden();
  await expect(page.locator('.gallery')).toBeHidden();
  await expect(page.locator('.print-only')).toBeVisible();
  await expect(page.locator('.steps')).toBeVisible();
  await expect(page.locator('#allergens')).toBeVisible();
});

test('shop preview mode shows drafts and cannot check out', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/piper-sandwich/shop/');
  await expect(page.locator('[data-product]')).toHaveCount(5);
  await expect(page.locator('#sales-banner')).toBeVisible();
  await expect(page.locator('.price.tbd')).toHaveCount(5);
  for (const b of await page.locator('[data-add]').all()) {
    await expect(b).toBeDisabled();
    await expect(b).toHaveText('Coming soon');
  }
  await expect(page.locator('[data-product="classic"]')).toContainText('Peanuts');
  await noSideScroll(page);
  expect(errors).toEqual([]);
});

test('shop cart: quantities, totals, sold out, persistence', async ({ page }) => {
  const errors = watchErrors(page);
  await withApi(page);
  await page.goto('/piper-sandwich/shop/');
  await expect(page.locator('#sales-banner')).toBeHidden();
  await expect(page.locator('[data-product="classic"] .price')).toHaveText('$6.50');
  await expect(page.locator('[data-product="grape"]')).toHaveClass(/soldout/);
  await expect(page.locator('[data-product="grape"] [data-add]')).toBeDisabled();
  await expect(page.locator('[data-product="two-pack"] [data-add]')).toHaveText('Coming soon');

  const classic = page.locator('[data-product="classic"]');
  await classic.locator('[data-step="1"]').click();
  await classic.locator('[data-step="1"]').click();
  await classic.locator('[data-add]').click();
  await expect(page.locator('#cart')).toHaveClass(/open/);
  await expect(page.locator('[data-total-cents]')).toHaveAttribute('data-total-cents', '1950');
  await page.click('.panel [data-close-cart].btn');

  await page.locator('[data-product="strawberry"] [data-add]').click();
  await expect(page.locator('[data-total-cents]')).toHaveAttribute('data-total-cents', String(1950 + 675));
  await expect(page.locator('[data-cart-count]')).toHaveText('4');

  // Cannot exceed stock: strawberry has 2.
  await page.locator('[data-line="strawberry"] [data-line-step="1"]').click();
  await page.locator('[data-line="strawberry"] [data-line-step="1"]').click();
  await expect(page.locator('[data-line="strawberry"] [data-line-qty]')).toHaveValue('2');
  await page.locator('[data-line="classic"] [data-remove]').click();
  await expect(page.locator('[data-total-cents]')).toHaveAttribute('data-total-cents', '1350');

  await page.reload();
  await expect(page.locator('[data-cart-count]')).toHaveText('2');
  await noSideScroll(page);
  expect(errors).toEqual([]);
});

test('checkout sends ids only and opens Stripe; sold-out answer is handled', async ({ page }) => {
  await withApi(page);
  const sent: unknown[] = [];
  let soldOut = true;
  await page.route(`${API}/checkout`, async (r) => {
    sent.push(r.request().postDataJSON());
    if (soldOut) return r.fulfill({ status: 409, json: { error: 'sold_out', sold_out: ['strawberry'] } });
    return r.fulfill({ json: { url: 'https://checkout.stripe.com/c/pay/cs_test_abc' } });
  });
  await page.route('https://checkout.stripe.com/**', (r) => r.fulfill({ body: '<h1>Stripe test checkout</h1>', contentType: 'text/html' }));
  await page.goto('/piper-sandwich/shop/');
  await page.locator('[data-product="strawberry"] [data-add]').click();
  await page.click('.panel [data-close-cart].btn');
  await page.locator('[data-product="classic"] [data-add]').click();
  await page.click('[data-checkout]');
  await expect(page.locator('[data-cart-msg]')).toContainText('sold out');
  await expect(page.locator('[data-line="strawberry"]')).toHaveCount(0);
  await expect(page.locator('[data-product="strawberry"] [data-add]')).toBeDisabled();

  soldOut = false;
  await page.click('[data-checkout]');
  await expect(page).toHaveURL(/checkout\.stripe\.com/);
  expect(sent[1]).toEqual({ items: [{ id: 'classic', quantity: 1 }] });
  expect(JSON.stringify(sent)).not.toContain('price');
});

test('checkout is refused when sales are disabled', async ({ page }) => {
  await withApi(page, { ...LIVE, sales_enabled: false });
  await page.goto('/piper-sandwich/shop/');
  await expect(page.locator('#sales-banner')).toBeVisible();
  await expect(page.locator('[data-product="classic"] [data-add]')).toBeDisabled();
});

test('order confirmation shows a paid order and clears the cart', async ({ page }) => {
  await page.addInitScript((api) => {
    (window as unknown as { PIPER_API_OVERRIDE: string }).PIPER_API_OVERRIDE = api;
    localStorage.setItem('piper.cart.v1', '{"classic":2}');
  }, API);
  await page.route(`${API}/order?**`, (r) => r.fulfill({ json: { status: 'paid', order_ref: 'AB12CD34', items: [{ name: 'Classic Piper PB&J', quantity: 2 }], total_cents: 1300 } }));
  await page.goto('/piper-sandwich/shop/thanks/?session_id=cs_test_abcdefghijklmnop');
  await expect(page.locator('#title')).toHaveText('Thank you! Your order is confirmed.');
  await expect(page.locator('#summary')).toContainText('2 × Classic Piper PB&J');
  await expect(page.locator('#summary')).toContainText('$13.00');
  expect(await page.evaluate(() => localStorage.getItem('piper.cart.v1'))).toBeNull();
});

test('Piper pages meet basic accessibility checks', async ({ page }) => {
  for (const path of ['/piper-sandwich/', '/piper-sandwich/recipe/', '/piper-sandwich/shop/']) {
    await page.goto(path);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('h1')).toHaveCount(1);
    expect(await page.locator('img:not([alt])').count()).toBe(0);
    const unnamed = await page.locator('button, a').evaluateAll((els) => els.filter((e) => !(e.getAttribute('aria-label') || e.textContent || '').trim()).length);
    expect(unnamed).toBe(0);
    await page.keyboard.press('Tab');
    await expect(page.locator('.skip')).toBeFocused();
  }
});

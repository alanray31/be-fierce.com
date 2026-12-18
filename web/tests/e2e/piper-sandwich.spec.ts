import { expect, test, type Page, type Route } from '@playwright/test';

// Piper Sandwich pages. The shop API is mocked: the "test" products below are TEST DATA ONLY.
const API = 'https://piper-api.test';
const PAGES = ['/piper-sandwich/', '/piper-sandwich/recipe/', '/piper-sandwich/shop/', '/piper-sandwich/order/'];

const errorsOf = (page: Page) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  return errors;
};

const product = (sku: string, name: string, price: number | null, stock: number) => ({
  sku, name, status: 'draft', badge: 'Test', flavor: 'raspberry', image: '/piper-sandwich/img/classic.svg',
  summary: `${name} summary`, description: 'Test product', ingredients: ['Bread'], allergens: ['Peanuts', 'Wheat (gluten)'],
  may_contain: ['Milk'], serves: '1 sandwich', price_cents: price, stock, sold_out: stock <= 0, purchasable: price != null && stock > 0,
});
const testProducts = () => [product('classic', 'Classic Piper PB&J', 600, 5), product('grape', 'Grape Piper PB&J', 600, 1),
  product('party-pack', 'Piper Sandwich Party Pack', 3000, 0)];

async function useTestApi(page: Page, onCheckout?: (route: Route) => Promise<void>) {
  await page.route('**/piper-sandwich/config.json', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ api: API }) }));
  await page.route(`${API}/products`, (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ mode: 'test', currency: 'usd', products: testProducts() }) }));
  if (onCheckout) await page.route(`${API}/checkout`, onCheckout);
}

for (const path of PAGES) {
  test(`${path} loads without errors or horizontal overflow`, async ({ page }) => {
    const errors = errorsOf(page);
    await page.goto(path, { waitUntil: 'networkidle' });
    expect(await page.title()).toMatch(/Piper/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    await expect(page.locator('h1')).toHaveCount(1);
    expect(errors).toEqual([]);
  });
}

test('pages meet basic accessibility checks', async ({ page }) => {
  for (const path of PAGES.slice(0, 3)) {
    await page.goto(path, { waitUntil: 'networkidle' });
    expect(await page.locator('img:not([alt])').count(), path).toBe(0);
    const unnamed = await page.$$eval('button, a[href]', (els) => els.filter((e) => !(e.getAttribute('aria-label') || e.textContent?.trim())).length);
    expect(unnamed, path).toBe(0);
    expect(await page.locator('html').getAttribute('lang')).toBe('en');
    await expect(page.locator('.skip')).toHaveAttribute('href', '#main');
  }
});

test('Be Fierce navigation links to Piper Sandwich and marks it current', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#nav-links a[href="/piper-sandwich/"]')).toHaveCount(1);
  await page.goto('/piper-sandwich/recipe/');
  await expect(page.locator('#nav-links a[href="/piper-sandwich/"]')).toHaveAttribute('aria-current', 'page');
  const seen = new Set<string>();
  for (const path of PAGES) {
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    for (const h of await page.$$eval('a[href^="/"]', (as) => as.map((a) => a.getAttribute('href')!.split('#')[0]))) if (h) seen.add(h);
  }
  for (const h of seen) expect((await page.request.get(h)).status(), h).toBe(200);
  for (const h of ['/piper-sandwich/img/classic.svg', '/piper-sandwich/img/step-6-slice.svg', '/piper-sandwich/config.json']) {
    expect((await page.request.get(h)).status(), h).toBe(200);
  }
});

test('recipe checklist counts, remembers and clears', async ({ page }) => {
  await page.goto('/piper-sandwich/recipe/');
  const status = page.locator('[data-checklist-status]');
  await expect(status).toHaveText('0 of 6 ready');
  await page.getByLabel('soft white sandwich bread').check();
  await page.getByLabel('creamy peanut butter').check();
  await expect(status).toHaveText('2 of 6 ready');
  await page.reload();
  await expect(page.getByLabel('soft white sandwich bread')).toBeChecked();
  await expect(status).toHaveText('2 of 6 ready');
  for (const box of await page.locator('[data-checklist] input').all()) await box.check();
  await expect(status).toHaveText('Everything is ready. Time to make it!');
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(status).toHaveText('0 of 6 ready');
});

test('recipe has six steps, allergen notices and variations with allergens', async ({ page }) => {
  await page.goto('/piper-sandwich/recipe/');
  const steps = page.locator('.steps h3');
  await expect(steps).toHaveText(['Wash your hands and prepare a clean surface', 'Lay out two slices of bread', 'Spread peanut butter on one slice',
    'Spread jelly on the other slice', 'Put the slices together', 'Slice and serve']);
  await expect(page.getByRole('heading', { name: 'Allergen notice' })).toBeVisible();
  for (const row of await page.locator('.pb-table tbody tr').all()) expect(await row.locator('.allergen').count()).toBeGreaterThan(0);
  const ld = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent() ?? '{}');
  expect(ld.recipeInstructions).toHaveLength(6);
});

test('print layout shows only the recipe', async ({ page }) => {
  await page.goto('/piper-sandwich/recipe/');
  await page.emulateMedia({ media: 'print' });
  for (const sel of ['.site-nav', '.site-footer', '.gallery-section', '.faq-section', '.rx-tools']) await expect(page.locator(sel).first()).toBeHidden();
  for (const sel of ['.steps', '.checklist', '#allergy-h', '.pb-table']) await expect(page.locator(sel).first()).toBeVisible();
  await expect(page.locator('.print-only')).toBeVisible();
  const pdf = await page.pdf({ format: 'Letter' }).catch(() => null); // Chrome only; proves the page paginates
  if (pdf) expect(pdf.length).toBeGreaterThan(10_000);
});

test('preview shop: drafts, sold out, cart math and closed checkout', async ({ page }) => {
  await page.goto('/piper-sandwich/shop/');
  await expect(page.locator('.product')).toHaveCount(5);
  await expect(page.locator('#shop-notice')).toContainText('not for sale yet');
  await expect(page.locator('[data-sku="party-pack"] [data-add]')).toBeDisabled();
  await expect(page.locator('[data-sku="party-pack"] .sold-tag')).toHaveText('Sold out');
  await expect(page.locator('[data-sku="classic"] .price')).toContainText('Price coming soon');
  await page.locator('[data-sku="classic"] [data-step="1"]').click();
  await page.locator('[data-sku="classic"] [data-add]').click();
  await page.locator('[data-sku="grape"] [data-add]').click();
  await expect(page.locator('#cart-count')).toHaveText('3');
  await page.locator('#cart-open').click();
  await expect(page.locator('#cart')).toBeVisible();
  await expect(page.locator('#cart-subtotal')).toHaveText('Price coming soon');
  await expect(page.locator('#checkout')).toBeDisabled();
  await expect(page.locator('#checkout')).toHaveText('Checkout opens soon');
  await page.locator('#cart-lines [data-sku="grape"] [data-cart-step="-1"]').click();
  await expect(page.locator('#cart-count')).toHaveText('2');
  await page.keyboard.press('Escape');
  await expect(page.locator('#cart')).toBeHidden();
  await page.reload();
  await expect(page.locator('#cart-count')).toHaveText('2'); // the cart is saved in this browser
});

test('test-mode checkout sends only SKUs and handles a sell-out, then goes to Stripe', async ({ page }) => {
  const bodies: Record<string, unknown>[] = [];
  let calls = 0;
  await useTestApi(page, async (route) => {
    bodies.push(JSON.parse(route.request().postData() ?? '{}'));
    calls += 1;
    if (calls === 1) {
      await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'sold_out', skus: ['grape'], stock: { grape: 0 }, message: 'Sorry' }) });
    } else {
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ url: 'https://checkout.stripe.com/c/pay/cs_test_abc', order: 'x' }) });
    }
  });
  await page.route('https://checkout.stripe.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<title>Stripe test</title><h1>Stripe Checkout (test)</h1>' }));
  await page.goto('/piper-sandwich/shop/');
  await expect(page.locator('#shop-notice')).toContainText('Stripe test mode');
  await page.locator('[data-sku="classic"] [data-step="1"]').click();
  await page.locator('[data-sku="classic"] [data-add]').click();
  await page.locator('[data-sku="grape"] [data-add]').click();
  await page.locator('#cart-open').click();
  await expect(page.locator('#cart-subtotal')).toHaveText('$18.00');
  await page.locator('#checkout').click();
  await expect(page.locator('#cart-msg')).toContainText('sold out');
  await expect(page.locator('#cart-count')).toHaveText('2');
  await expect(page.locator('#cart-subtotal')).toHaveText('$12.00');
  await expect(page.locator('[data-sku="grape"] .sold-tag')).toHaveText('Sold out');
  await page.locator('#checkout').click();
  await page.waitForURL('https://checkout.stripe.com/**');
  expect(bodies[0]).toEqual({ items: [{ sku: 'classic', qty: 2 }, { sku: 'grape', qty: 1 }], key: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  expect(Object.keys(bodies[1])).toEqual(['items', 'key']);
  expect(JSON.stringify(bodies)).not.toMatch(/price|cents|amount/);
});

test('a non-Stripe checkout URL is never followed', async ({ page }) => {
  await useTestApi(page, (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ url: 'https://evil.example/pay' }) }));
  await page.goto('/piper-sandwich/shop/');
  await page.locator('[data-sku="classic"] [data-add]').click();
  await page.locator('#cart-open').click();
  await page.locator('#checkout').click();
  await expect(page.locator('#cart-msg')).not.toBeEmpty();
  expect(page.url()).toContain('/piper-sandwich/shop/');
});

test('closed checkout and canceled checkout messages', async ({ page }) => {
  await useTestApi(page, (r) => r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'checkout_closed', message: 'The Piper Sandwich Shop is not taking orders yet.' }) }));
  await page.goto('/piper-sandwich/shop/?checkout=canceled');
  await expect(page.locator('#toast')).toHaveText('Checkout canceled. Your cart is saved.');
  await page.locator('[data-sku="classic"] [data-add]').click();
  await page.locator('#cart-open').click();
  await page.locator('#checkout').click();
  await expect(page.locator('#cart-msg')).toHaveText('The Piper Sandwich Shop is not taking orders yet.');
});

test('order confirmation shows paid, failed and unknown orders', async ({ page }) => {
  await page.route('**/piper-sandwich/config.json', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ api: API }) }));
  let status = 'paid';
  await page.route(`${API}/order?**`, (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({
    status, reference: 'AB12CD34', currency: 'usd', amount_total: 1800, items: [{ name: 'Classic Piper PB&J', qty: 3, unit: 600 }] }) }));
  await page.goto('/piper-sandwich/order/?session_id=cs_test_abcdefghijklmnop');
  await expect(page.locator('#receipt h1')).toHaveText('Thank you!');
  await expect(page.locator('#receipt .total')).toContainText('$18.00');
  await expect(page.locator('#receipt')).toContainText('AB12CD34');
  status = 'failed';
  await page.reload();
  await expect(page.locator('#receipt h1')).toHaveText('Payment did not go through');
  await page.goto('/piper-sandwich/order/?session_id=bogus');
  await expect(page.locator('#receipt h1')).toHaveText('No order to show');
});

test.describe('iPhone layout', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
  test('shop and cart fit an iPhone screen and buttons are big enough to tap', async ({ page }) => {
    await page.goto('/piper-sandwich/shop/');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    for (const sel of ['[data-sku="classic"] [data-add]', '[data-sku="classic"] [data-step="1"]', '#cart-open']) {
      const box = (await page.locator(sel).boundingBox())!;
      expect(box.height, sel).toBeGreaterThanOrEqual(44);
    }
    await page.locator('[data-sku="classic"] [data-add]').tap();
    await page.locator('#cart-open').tap();
    const dialog = (await page.locator('#cart').boundingBox())!;
    expect(dialog.width).toBeGreaterThanOrEqual(389);
    await expect(page.locator('#checkout')).toBeInViewport();
  });
  test('the sandwich headline fits', async ({ page }) => {
    await page.goto('/piper-sandwich/');
    for (const layer of await page.locator('.stack .layer').all()) {
      const box = (await layer.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(390);
    }
  });
});

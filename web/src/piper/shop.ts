// Piper Sandwich Shop page: product cards, quantity steppers, the cart drawer and checkout.
import { initSite } from '../shared/site';
import { add, ALLERGEN_STATEMENT, money, parseCart, payload, reconcile, setQty, subtotal, units, type Cart, type Product } from './cart';
import { loadShop, startCheckout, type ShopState } from './api';

const CART_KEY = 'piper.cart';
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

let state: ShopState = { mode: 'preview', products: [], api: '' };
let cart: Cart = {};
let checkoutKey = '';
const picked: Record<string, number> = {};

function store(): Storage | null { try { return window.localStorage; } catch { return null; } }
function saveCart(): void {
  store()?.setItem(CART_KEY, JSON.stringify(cart));
  checkoutKey = ''; // a changed cart is a new checkout
}

function toast(text: string): void {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  window.clearTimeout(Number(t.dataset.timer));
  t.dataset.timer = String(window.setTimeout(() => { t.hidden = true; }, 2600));
}

const productOf = (sku: string) => state.products.find((p) => p.sku === sku);

function card(p: Product): string {
  const qty = picked[p.sku] ?? 1;
  const price = p.price_cents == null ? '<p class="price">Price coming soon <small>(draft product)</small></p>' : `<p class="price">${money(p.price_cents)}</p>`;
  const stock = p.sold_out ? '' : p.stock <= 3 ? `<p class="small" style="margin:0 0 8px;color:var(--pb-raspberry);font-weight:700">Only ${p.stock} left</p>` : '';
  return `<article class="product${p.sold_out ? ' sold-out' : ''}" data-sku="${esc(p.sku)}" aria-labelledby="p-${esc(p.sku)}">
  <div class="art"><img src="${esc(p.image)}" alt="" width="320" height="240" loading="lazy" decoding="async"></div>
  <span class="badge">${esc(p.badge)}</span>${p.sold_out ? '<span class="sold-tag">Sold out</span>' : ''}
  <h2 id="p-${esc(p.sku)}">${esc(p.name)}</h2>
  ${price}${stock}
  <p class="summary">${esc(p.summary)}</p>
  <p style="margin:0 0 4px"><b>Allergens:</b> ${p.allergens.map((a) => `<span class="allergen">${esc(a)}</span>`).join('')}</p>
  <details>
    <summary>Ingredients and details</summary>
    <p style="margin:0 0 8px">${esc(p.description)}</p>
    <ul>${p.ingredients.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>
    <p style="margin:0 0 6px"><b>Serves:</b> ${esc(p.serves)}</p>
    <p style="margin:0"><b>May contain:</b> ${p.may_contain.map((a) => `<span class="allergen soft">${esc(a)}</span>`).join('')}</p>
  </details>
  <div class="buy">
    <div class="stepper" role="group" aria-label="Quantity of ${esc(p.name)}">
      <button type="button" data-step="-1" aria-label="One fewer" ${p.sold_out || qty <= 1 ? 'disabled' : ''}>&minus;</button>
      <output aria-live="polite">${p.sold_out ? 0 : qty}</output>
      <button type="button" data-step="1" aria-label="One more" ${p.sold_out || qty >= Math.min(10, p.stock) ? 'disabled' : ''}>+</button>
    </div>
    <button class="pb-btn" type="button" data-add ${p.sold_out ? 'disabled' : ''}>${p.sold_out ? 'Sold out' : 'Add to cart'}</button>
  </div>
</article>`;
}

function renderProducts(): void {
  $('#products').innerHTML = state.products.map(card).join('');
  $('#products').setAttribute('aria-busy', 'false');
}

function renderNotice(): void {
  const n = $('#shop-notice');
  if (state.mode === 'test') {
    n.innerHTML = '<p><b>Stripe test mode.</b> This is a staging shop: no real cards are charged and no sandwiches are sent. Use card 4242 4242 4242 4242 with any future date and any CVC.</p>';
  } else {
    n.innerHTML = '<p><b>Sandwiches are not for sale yet.</b> These are proposed products. Orders open once prices, labels, safe preparation and delivery are ready for our area. You can still try the cart.</p>';
  }
}

function renderCart(): void {
  const count = units(cart);
  $('#cart-count').textContent = String(count);
  $('#cart-open').setAttribute('aria-label', `Open cart, ${count} item${count === 1 ? '' : 's'}`);
  const lines = Object.entries(cart).map(([sku, qty]) => {
    const p = productOf(sku);
    if (!p) return '';
    return `<li data-sku="${esc(sku)}">
      <img src="${esc(p.image)}" alt="" width="64" height="48">
      <div><div class="name">${esc(p.name)}</div><div class="each">${money(p.price_cents)}${p.price_cents == null ? '' : ' each'}</div></div>
      <div class="stepper" role="group" aria-label="Quantity of ${esc(p.name)} in cart">
        <button type="button" data-cart-step="-1" aria-label="${qty === 1 ? 'Remove' : 'One fewer'} ${esc(p.name)}">&minus;</button>
        <output>${qty}</output>
        <button type="button" data-cart-step="1" aria-label="One more ${esc(p.name)}">+</button>
      </div></li>`;
  }).join('');
  $('#cart-lines').innerHTML = lines || '<li class="cart-empty" style="display:block">Your cart is empty. Pick a sandwich to get started.</li>';
  const sub = subtotal(cart, state.products);
  $('#cart-subtotal').textContent = count ? money(sub) : money(0);
  const btn = $<HTMLButtonElement>('#checkout');
  const open = state.mode === 'test' && !!state.api;
  btn.disabled = !count || !open || sub == null;
  btn.textContent = open ? 'Check out securely with Stripe' : 'Checkout opens soon';
  $('#checkout-note').textContent = open
    ? 'You will finish paying on Stripe. We never see or store your card.'
    : 'Checkout is closed while we finish food safety, labeling and delivery checks.';
}

function setCart(next: Cart): void {
  cart = next;
  saveCart();
  renderCart();
}

async function checkout(): Promise<void> {
  const btn = $<HTMLButtonElement>('#checkout');
  const msg = $('#cart-msg');
  btn.disabled = true;
  btn.textContent = 'Opening checkout…';
  msg.textContent = '';
  checkoutKey ||= crypto.randomUUID();
  const r = await startCheckout(state.api, payload(cart, checkoutKey));
  if (r.ok && r.url) { window.location.assign(r.url); return; }
  if (r.error === 'sold_out' && r.stock) {
    for (const [sku, n] of Object.entries(r.stock)) {
      const p = productOf(sku);
      if (p) { p.stock = n; p.sold_out = n <= 0; }
    }
    const fixed = reconcile(cart, state.products);
    setCart(fixed.cart);
    renderProducts();
    msg.textContent = 'Some items just sold out, so your cart was updated. Check it and try again.';
  } else {
    msg.textContent = r.message ?? 'Checkout did not start. Try again in a moment.';
    renderCart();
  }
}

function bind(): void {
  $('#products').addEventListener('click', (e) => {
    const el = e.target as HTMLElement;
    const art = el.closest<HTMLElement>('.product');
    if (!art) return;
    const sku = art.dataset.sku!;
    const p = productOf(sku);
    if (!p || p.sold_out) return;
    const step = el.closest<HTMLElement>('[data-step]');
    if (step) {
      picked[sku] = Math.max(1, Math.min(Math.min(10, p.stock), (picked[sku] ?? 1) + Number(step.dataset.step)));
      art.querySelector('output')!.textContent = String(picked[sku]);
      const [minus, plus] = art.querySelectorAll<HTMLButtonElement>('[data-step]');
      minus.disabled = picked[sku] <= 1;
      plus.disabled = picked[sku] >= Math.min(10, p.stock);
      return;
    }
    if (el.closest('[data-add]')) {
      const want = picked[sku] ?? 1;
      const r = add(cart, sku, want, p);
      if (units(r.cart) === units(cart)) { toast('That is as many as we can fit in one order.'); return; }
      setCart(r.cart);
      toast(r.limited ? `Added what was left: ${p.name}` : `Added to cart: ${want} × ${p.name}`);
    }
  });

  const dialog = $<HTMLDialogElement>('#cart');
  $('#cart-open').addEventListener('click', () => { renderCart(); dialog.showModal(); });
  $('#cart-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  $('#cart-lines').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-cart-step]');
    const li = b?.closest<HTMLElement>('li');
    if (!b || !li) return;
    const sku = li.dataset.sku!;
    const r = setQty(cart, sku, (cart[sku] ?? 0) + Number(b.dataset.cartStep), productOf(sku));
    if (r.limited) $('#cart-msg').textContent = 'That is all we have of that one.';
    setCart(r.cart);
  });
  $('#checkout').addEventListener('click', () => { void checkout(); });
}

async function main(): Promise<void> {
  initSite();
  $('#allergen-statement').textContent = ALLERGEN_STATEMENT;
  cart = parseCart(store()?.getItem(CART_KEY) ?? null);
  bind();
  state = await loadShop();
  const fixed = reconcile(cart, state.products);
  cart = fixed.cart;
  store()?.setItem(CART_KEY, JSON.stringify(cart));
  renderNotice();
  renderProducts();
  renderCart();
  if (new URLSearchParams(location.search).get('checkout') === 'canceled') toast('Checkout canceled. Your cart is saved.');
  if (fixed.changed.length) toast('Your cart changed because something sold out.');
}

void main();

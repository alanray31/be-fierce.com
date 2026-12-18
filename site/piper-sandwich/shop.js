// Piper Sandwich Shop: product cards, cart and Stripe Checkout hand-off.
//
// Trust model: this page shows prices for convenience only. The browser sends product ids and quantities;
// the shop API reads prices and stock from its own table and creates the Stripe Checkout Session, so the
// amount charged never comes from here. products.json holds names, photos, ingredients and allergens only.
(() => {
  'use strict';

  const MAX_QTY = 20;          // per product, matches the API
  const MAX_LINES = 10;        // distinct products per order, matches the API
  const CART_KEY = 'piper.cart.v1';
  const ID = /^[a-z0-9-]{1,40}$/;

  // ---- Pure cart helpers (exported for tests on window.PiperCart) ----
  const clampQty = (n) => Math.max(0, Math.min(MAX_QTY, Math.floor(Number(n) || 0)));

  function normalize(cart, products) {
    const out = {};
    for (const [id, qty] of Object.entries(cart || {})) {
      const p = products[id];
      const q = clampQty(qty);
      if (!ID.test(id) || !p || !p.buyable || q === 0) continue;
      out[id] = Math.min(q, p.stock ?? MAX_QTY);
      if (Object.keys(out).length >= MAX_LINES) break;
    }
    return out;
  }

  function totals(cart, products) {
    let cents = 0;
    let count = 0;
    for (const [id, qty] of Object.entries(cart)) {
      cents += products[id].price_cents * qty;
      count += qty;
    }
    return { cents, count };
  }

  const money = (cents) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

  window.PiperCart = { clampQty, normalize, totals, money, MAX_QTY, MAX_LINES };

  // ---- Page ----
  const api = (window.PIPER_API_OVERRIDE ?? document.querySelector('meta[name="piper-api"]')?.content ?? '').replace(/\/$/, '');
  const grid = document.getElementById('products');
  const drawer = document.getElementById('cart');
  const els = {
    count: document.querySelector('[data-cart-count]'),
    items: document.querySelector('[data-cart-items]'),
    totals: document.querySelector('[data-cart-totals]'),
    msg: document.querySelector('[data-cart-msg]'),
    checkout: document.querySelector('[data-checkout]'),
    open: document.querySelector('[data-open-cart]'),
    banner: document.getElementById('sales-banner'),
  };
  if (!grid) return;

  let products = {};
  let order = [];
  let salesEnabled = false;
  let cart = {};

  const load = () => { try { return JSON.parse(localStorage.getItem(CART_KEY) || '{}'); } catch { return {}; } };
  const save = () => { try { localStorage.setItem(CART_KEY, JSON.stringify(cart)); } catch { /* private mode */ } };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function fetchJSON(url, opts) {
    const r = await fetch(url, { ...opts, headers: { 'content-type': 'application/json' } });
    let body = {};
    try { body = await r.json(); } catch { /* empty */ }
    return { ok: r.ok, status: r.status, body };
  }

  async function init() {
    const catalog = await fetchJSON('/piper-sandwich/products.json');
    for (const p of catalog.body.products || []) {
      products[p.id] = { ...p, price_cents: null, stock: 0, status: 'draft', buyable: false };
      order.push(p.id);
    }
    if (api) {
      try {
        const live = await fetchJSON(`${api}/products`);
        if (live.ok) {
          salesEnabled = live.body.sales_enabled === true;
          for (const l of live.body.products || []) {
            const p = products[l.id];
            if (!p) continue;
            Object.assign(p, { price_cents: l.price_cents, stock: l.stock, status: l.status });
            p.buyable = salesEnabled && l.status === 'active' && Number.isInteger(l.price_cents) && l.price_cents > 0 && l.stock > 0;
          }
        }
      } catch { /* API unreachable: preview mode */ }
    }
    if (els.banner) els.banner.hidden = salesEnabled;
    cart = normalize(load(), products);
    save();
    render();
    renderCart();
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }

  function priceLabel(p) {
    if (p.status === 'draft' || !Number.isInteger(p.price_cents)) return '<span class="price tbd">Price coming soon</span>';
    return `<span class="price">${money(p.price_cents)}</span>`;
  }

  function render() {
    grid.innerHTML = order.map((id) => {
      const p = products[id];
      const soldOut = p.status === 'active' && p.stock <= 0;
      const state = p.buyable ? '' : soldOut ? 'Sold out' : 'Coming soon';
      return `
      <article class="product${soldOut ? ' soldout' : ''}" id="${esc(id)}" data-product="${esc(id)}">
        <img src="${esc(p.image)}" width="640" height="480" alt="${esc(p.name)}" loading="lazy">
        <div class="body">
          <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start">
            <h3 style="margin:0">${esc(p.name)}</h3>${p.status === 'draft' ? '<span class="chip chip-warn">Draft</span>' : ''}
          </div>
          <p style="margin:0;color:var(--muted)">${esc(p.description)}</p>
          <div>${priceLabel(p)} <span style="color:var(--muted);font-size:.9rem">· ${esc(p.serves)}</span></div>
          <p style="margin:0"><strong>Contains:</strong> ${p.allergens.map(esc).join(', ')}</p>
          <details><summary>Ingredients</summary><ul>${p.ingredients.map((i) => `<li>${esc(i)}</li>`).join('')}</ul></details>
          <div class="buy">
            <div class="qty" role="group" aria-label="Quantity for ${esc(p.name)}">
              <button type="button" data-step="-1" aria-label="Decrease quantity" ${p.buyable ? '' : 'disabled'}>−</button>
              <input type="number" inputmode="numeric" min="1" max="${MAX_QTY}" value="1" aria-label="Quantity" ${p.buyable ? '' : 'disabled'}>
              <button type="button" data-step="1" aria-label="Increase quantity" ${p.buyable ? '' : 'disabled'}>+</button>
            </div>
            <button class="btn btn-pb" type="button" data-add ${p.buyable ? '' : 'disabled aria-disabled="true"'}>${state || 'Add to cart'}</button>
          </div>
        </div>
      </article>`;
    }).join('');
  }

  function renderCart() {
    const { cents, count } = totals(cart, products);
    els.count.textContent = String(count);
    const ids = Object.keys(cart);
    els.items.innerHTML = ids.length ? ids.map((id) => {
      const p = products[id];
      return `<div class="line" data-line="${esc(id)}">
        <img src="${esc(p.image)}" width="64" height="48" alt="">
        <div><strong>${esc(p.name)}</strong><br>
          <div class="qty" style="margin-top:6px" role="group" aria-label="Quantity for ${esc(p.name)}">
            <button type="button" data-line-step="-1" aria-label="Decrease">−</button>
            <input type="number" min="1" max="${MAX_QTY}" value="${cart[id]}" aria-label="Quantity" data-line-qty>
            <button type="button" data-line-step="1" aria-label="Increase">+</button>
          </div>
          <button class="remove" type="button" data-remove>Remove</button></div>
        <div>${money(p.price_cents * cart[id])}</div></div>`;
    }).join('') : '<p style="color:var(--muted)">Your cart is empty.</p>';
    els.totals.innerHTML = ids.length ? `<div><span>Items</span><span data-total-count>${count}</span></div>
      <div class="grand"><span>Subtotal</span><span data-total-cents="${cents}">${money(cents)}</span></div>` : '';
    els.checkout.disabled = !ids.length || !salesEnabled;
  }

  function setQty(id, qty) {
    const q = clampQty(qty);
    if (q === 0) delete cart[id]; else cart[id] = q;
    cart = normalize(cart, products);
    save();
    renderCart();
  }

  function openCart(open) {
    drawer.classList.toggle('open', open);
    drawer.setAttribute('aria-hidden', String(!open));
    els.open.setAttribute('aria-expanded', String(open));
    if (open) drawer.querySelector('[data-close-cart].btn')?.focus(); else els.open.focus();
  }

  grid.addEventListener('click', (e) => {
    const card = e.target.closest('[data-product]');
    if (!card) return;
    const input = card.querySelector('.qty input');
    const step = e.target.closest('[data-step]');
    if (step) input.value = String(Math.max(1, clampQty(Number(input.value) + Number(step.dataset.step))));
    if (e.target.closest('[data-add]')) {
      const id = card.dataset.product;
      setQty(id, (cart[id] || 0) + Math.max(1, clampQty(input.value)));
      els.msg.className = 'msg ok';
      els.msg.textContent = `${products[id].name} added to your cart.`;
      openCart(true);
    }
  });

  els.items.addEventListener('click', (e) => {
    const line = e.target.closest('[data-line]');
    if (!line) return;
    const id = line.dataset.line;
    if (e.target.closest('[data-remove]')) setQty(id, 0);
    const step = e.target.closest('[data-line-step]');
    if (step) setQty(id, Math.max(1, cart[id] + Number(step.dataset.lineStep)));
  });
  els.items.addEventListener('change', (e) => {
    const line = e.target.closest('[data-line]');
    if (line && e.target.matches('[data-line-qty]')) setQty(line.dataset.line, Math.max(1, clampQty(e.target.value)));
  });

  els.open.addEventListener('click', () => openCart(true));
  drawer.addEventListener('click', (e) => { if (e.target.closest('[data-close-cart]')) openCart(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && drawer.classList.contains('open')) openCart(false); });

  els.checkout.addEventListener('click', async () => {
    if (!api || !salesEnabled) { els.msg.className = 'msg'; els.msg.textContent = 'Ordering is not open yet.'; return; }
    els.checkout.disabled = true;
    els.msg.className = 'msg ok';
    els.msg.textContent = 'Opening secure checkout…';
    try {
      const items = Object.entries(cart).map(([id, quantity]) => ({ id, quantity }));
      const r = await fetchJSON(`${api}/checkout`, { method: 'POST', body: JSON.stringify({ items }) });
      if (r.ok && /^https:\/\/checkout\.stripe\.com\//.test(r.body.url || '')) { location.assign(r.body.url); return; }
      els.msg.className = 'msg';
      if (r.status === 409 && Array.isArray(r.body.sold_out)) {
        for (const id of r.body.sold_out) if (products[id]) { products[id].stock = 0; products[id].buyable = false; delete cart[id]; }
        save(); render(); renderCart();
        els.msg.textContent = 'Sorry, something in your cart just sold out. We removed it. Please review your cart.';
      } else if (r.status === 429) {
        els.msg.textContent = 'Too many tries. Please wait a minute and try again.';
      } else {
        els.msg.textContent = r.body.message || 'Checkout is not available right now. Please try again later.';
      }
    } catch {
      els.msg.className = 'msg';
      els.msg.textContent = 'We could not reach checkout. Check your connection and try again.';
    }
    els.checkout.disabled = !Object.keys(cart).length || !salesEnabled;
  });

  init();
})();

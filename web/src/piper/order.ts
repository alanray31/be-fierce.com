// Order confirmation: shows what the server recorded for this Stripe Checkout session.
// The page never trusts the redirect alone; payment is confirmed by Stripe's signed webhook.
import { initSite } from '../shared/site';
import { apiBase } from './api';
import { money } from './cart';

interface Order { status: 'paid' | 'processing' | 'expired' | 'failed' | 'contact_us'; reference: string; currency: string; amount_total: number; items: { name: string; qty: number; unit: number }[] }

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const COPY: Record<Order['status'], [string, string]> = {
  paid: ['Thank you!', 'Your payment went through. This was a Stripe test-mode order, so no real card was charged and nothing will be delivered.'],
  processing: ['Almost there', 'Stripe is still confirming your payment. This page checks again in a few seconds.'],
  expired: ['Checkout timed out', 'The checkout expired before payment, so you were not charged. Your items are back in stock.'],
  failed: ['Payment did not go through', 'Your bank declined the payment, so you were not charged. You can try again from the shop.'],
  contact_us: ['We need to check this order', 'Something about this order needs a person to look at it. Email befiercesports@gmail.com with your reference and we will sort it out.'],
};

async function load(box: HTMLElement, tries = 0): Promise<void> {
  const sid = new URLSearchParams(location.search).get('session_id') ?? '';
  const api = await apiBase();
  if (!/^cs_test_[A-Za-z0-9]{10,200}$/.test(sid) || !api) {
    box.innerHTML = '<h1>No order to show</h1><p>This page shows an order after checkout. Start at the shop.</p><p><a class="pb-btn" href="/piper-sandwich/shop/">Go to the shop</a></p>';
    return;
  }
  let order: Order | null = null;
  try {
    const r = await fetch(`${api}/order?session_id=${encodeURIComponent(sid)}`);
    if (r.ok) order = (await r.json()) as Order;
  } catch { order = null; }
  if (!order) {
    box.innerHTML = '<h1>We could not find that order</h1><p>If you just paid, wait a moment and refresh. Still missing? Email befiercesports@gmail.com.</p>';
    return;
  }
  if (order.status === 'processing' && tries < 6) window.setTimeout(() => { void load(box, tries + 1); }, 3000);
  if (order.status === 'paid') { try { localStorage.removeItem('piper.cart'); } catch { /* storage blocked */ } }
  const [title, text] = COPY[order.status] ?? COPY.contact_us;
  box.innerHTML = `<h1>${esc(title)}</h1><p>${esc(text)}</p>
    <p><b>Order reference:</b> ${esc(order.reference)}</p>
    <ul>${order.items.map((i) => `<li><span>${i.qty} × ${esc(i.name)}</span><span>${money(i.unit * i.qty, order!.currency)}</span></li>`).join('')}</ul>
    <div class="total"><span>Total</span><span>${money(order.amount_total, order.currency)}</span></div>
    <div class="pb-actions"><a class="pb-btn alt" href="/piper-sandwich/shop/">Back to the shop</a><a class="pb-btn alt" href="/piper-sandwich/recipe/">Make one at home</a></div>`;
}

initSite();
void load(document.querySelector<HTMLElement>('#receipt')!);

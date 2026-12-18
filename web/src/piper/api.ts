// Talks to the Piper shop API. The API address lives in /piper-sandwich/config.json so the
// same build works with no API (preview), a staging API, or later a production one.
import { previewProducts, type Product } from './cart';

export interface ShopState {
  mode: 'preview' | 'disabled' | 'test';
  products: Product[];
  api: string;
}

let configured: Promise<string> | null = null;

export function apiBase(): Promise<string> {
  configured ??= fetch('/piper-sandwich/config.json', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : {}))
    .then((c: { api?: unknown }) => (typeof c.api === 'string' && /^https:\/\/[a-z0-9.-]+(\/)?$/.test(c.api) ? c.api.replace(/\/$/, '') : ''))
    .catch(() => '');
  return configured;
}

export async function loadShop(): Promise<ShopState> {
  const api = await apiBase();
  if (!api) return { mode: 'preview', products: previewProducts(), api };
  try {
    const r = await fetch(`${api}/products`, { headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error(String(r.status));
    const data = (await r.json()) as { mode: 'disabled' | 'test'; products: Product[] };
    return { mode: data.mode, products: data.products, api };
  } catch {
    return { mode: 'preview', products: previewProducts(), api: '' };
  }
}

export interface CheckoutResult { ok: boolean; status: number; url?: string; error?: string; message?: string; skus?: string[]; stock?: Record<string, number> }

export async function startCheckout(api: string, body: unknown): Promise<CheckoutResult> {
  try {
    const r = await fetch(`${api}/checkout`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = (await r.json().catch(() => ({}))) as Omit<CheckoutResult, 'ok' | 'status'>;
    const url = typeof data.url === 'string' && data.url.startsWith('https://checkout.stripe.com/') ? data.url : undefined;
    return { ...data, url, ok: r.ok && !!url, status: r.status };
  } catch {
    return { ok: false, status: 0, message: 'Could not reach the shop. Check your connection and try again.' };
  }
}

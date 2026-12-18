// Cart rules for the Piper Sandwich Shop. Pure functions (no DOM) so they are unit tested.
// The browser never decides a price that is charged: checkout sends only SKUs and quantities,
// and the server prices them from its own catalog. These totals are for display only.
import catalog from '../../../backend/piper-shop/catalog.json';

export interface Product {
  sku: string;
  name: string;
  status: string;
  badge: string;
  flavor: string;
  image: string;
  summary: string;
  description: string;
  ingredients: string[];
  allergens: string[];
  may_contain: string[];
  serves: string;
  price_cents: number | null;
  stock: number;
  sold_out: boolean;
  purchasable: boolean;
}

export type Cart = Record<string, number>;

export const MAX_QTY: number = catalog.max_qty_per_item;
export const MAX_UNITS: number = catalog.max_units_per_order;
export const CURRENCY: string = catalog.currency;
export const ALLERGEN_STATEMENT: string = catalog.allergen_statement;

/** The catalog as the page shows it before (or without) the shop API: drafts, no prices. */
export function previewProducts(): Product[] {
  return catalog.products.map((p) => ({
    sku: p.sku, name: p.name, status: p.status, badge: p.badge, flavor: p.flavor, image: p.image,
    summary: p.summary, description: p.description, ingredients: p.ingredients, allergens: p.allergens,
    may_contain: p.may_contain, serves: p.serves,
    price_cents: null, stock: p.test_stock, sold_out: p.test_stock <= 0, purchasable: false,
  }));
}

export const units = (cart: Cart): number => Object.values(cart).reduce((a, b) => a + b, 0);

/** Most of `sku` this cart may hold: the per-item cap, stock, and the order-size cap. */
export function room(cart: Cart, sku: string, product?: Pick<Product, 'stock'>): number {
  const others = units(cart) - (cart[sku] ?? 0);
  const stock = product ? Math.max(0, product.stock) : MAX_QTY;
  return Math.max(0, Math.min(MAX_QTY, stock, MAX_UNITS - others));
}

/** Set a quantity (0 removes). Returns the new cart and whether the request had to be reduced. */
export function setQty(cart: Cart, sku: string, qty: number, product?: Pick<Product, 'stock'>): { cart: Cart; limited: boolean } {
  const want = Math.max(0, Math.floor(Number.isFinite(qty) ? qty : 0));
  const q = Math.min(want, room(cart, sku, product));
  const next = { ...cart };
  if (q > 0) next[sku] = q; else delete next[sku];
  return { cart: next, limited: q < want };
}

export function add(cart: Cart, sku: string, qty: number, product?: Pick<Product, 'stock'>): { cart: Cart; limited: boolean } {
  return setQty(cart, sku, (cart[sku] ?? 0) + qty, product);
}

/** Drop unknown or sold-out items and trim to stock. `changed` names what moved. */
export function reconcile(cart: Cart, products: Product[]): { cart: Cart; changed: string[] } {
  const by = new Map(products.map((p) => [p.sku, p]));
  let next: Cart = {};
  const changed: string[] = [];
  for (const [sku, qty] of Object.entries(cart)) {
    const p = by.get(sku);
    if (!p || p.sold_out) { changed.push(sku); continue; }
    const r = setQty(next, sku, qty, p);
    if (r.limited) changed.push(sku);
    next = r.cart;
  }
  return { cart: next, changed };
}

/** Display subtotal in cents, or null when any item has no price yet. */
export function subtotal(cart: Cart, products: Product[]): number | null {
  let total = 0;
  for (const [sku, qty] of Object.entries(cart)) {
    const p = products.find((x) => x.sku === sku);
    if (!p || p.price_cents == null) return null;
    total += p.price_cents * qty;
  }
  return total;
}

/** The only thing checkout sends: SKUs and quantities. */
export const payload = (cart: Cart, key: string) => ({
  items: Object.entries(cart).sort(([a], [b]) => (a < b ? -1 : 1)).map(([sku, qty]) => ({ sku, qty })),
  key,
});

export function money(cents: number | null, currency = CURRENCY): string {
  if (cents == null) return 'Price coming soon';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency.toUpperCase() }).format(cents / 100);
}

/** Parse a stored cart, keeping only sane entries. */
export function parseCart(raw: string | null): Cart {
  try {
    const v: unknown = JSON.parse(raw ?? '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Cart = {};
    for (const [k, q] of Object.entries(v as Record<string, unknown>)) {
      if (/^[a-z0-9-]{1,32}$/.test(k) && Number.isInteger(q) && (q as number) > 0) out[k] = Math.min(q as number, MAX_QTY);
    }
    return out;
  } catch {
    return {};
  }
}

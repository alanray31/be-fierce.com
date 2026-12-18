import { describe, expect, it } from 'vitest';
import { add, MAX_QTY, MAX_UNITS, money, parseCart, payload, previewProducts, reconcile, room, setQty, subtotal, units, type Product } from '../../src/piper/cart';

const p = (sku: string, price: number | null, stock: number): Product => ({
  ...previewProducts()[0], sku, price_cents: price, stock, sold_out: stock <= 0, purchasable: price != null && stock > 0,
});

describe('Piper cart', () => {
  it('previews all five drafts without prices', () => {
    const items = previewProducts();
    expect(items.map((x) => x.sku)).toEqual(['classic', 'strawberry', 'grape', 'two-pack', 'party-pack']);
    expect(items.every((x) => x.price_cents === null && !x.purchasable && x.status === 'draft')).toBe(true);
    expect(items.find((x) => x.sku === 'party-pack')!.sold_out).toBe(true);
  });

  it('adds, merges and removes', () => {
    let c = add({}, 'classic', 2).cart;
    c = add(c, 'classic', 1).cart;
    expect(c).toEqual({ classic: 3 });
    expect(setQty(c, 'classic', 0).cart).toEqual({});
    expect(setQty(c, 'classic', -4).cart).toEqual({});
    expect(setQty(c, 'classic', Number.NaN).cart).toEqual({});
  });

  it('caps each item, the order size and stock', () => {
    expect(add({}, 'classic', 50)).toEqual({ cart: { classic: MAX_QTY }, limited: true });
    expect(add({}, 'grape', 5, { stock: 2 })).toEqual({ cart: { grape: 2 }, limited: true });
    const full = { classic: 10, grape: 9 };
    expect(room(full, 'strawberry')).toBe(MAX_UNITS - 19);
    expect(add(full, 'strawberry', 5).cart.strawberry).toBe(1);
    expect(add({}, 'x', 1, { stock: 0 }).cart).toEqual({});
  });

  it('totals in cents and refuses to total unpriced drafts', () => {
    const items = [p('classic', 600, 5), p('two-pack', 1100, 5), p('draft', null, 5)];
    expect(subtotal({ classic: 2, 'two-pack': 1 }, items)).toBe(2300);
    expect(subtotal({ classic: 1, draft: 1 }, items)).toBeNull();
    expect(subtotal({}, items)).toBe(0);
    expect(units({ classic: 2, 'two-pack': 1 })).toBe(3);
    expect(money(2300)).toBe('$23.00');
    expect(money(null)).toBe('Price coming soon');
  });

  it('reconciles with live stock', () => {
    const items = [p('classic', 600, 1), p('grape', 600, 0)];
    expect(reconcile({ classic: 3, grape: 1, gone: 2 }, items)).toEqual({ cart: { classic: 1 }, changed: ['classic', 'grape', 'gone'] });
  });

  it('sends only skus and quantities', () => {
    expect(payload({ grape: 1, classic: 2 }, 'k')).toEqual({ items: [{ sku: 'classic', qty: 2 }, { sku: 'grape', qty: 1 }], key: 'k' });
  });

  it('ignores a tampered saved cart', () => {
    expect(parseCart('{"classic":2,"<script>":1,"grape":-1,"strawberry":2.5,"two-pack":999}')).toEqual({ classic: 2, 'two-pack': MAX_QTY });
    expect(parseCart('nope')).toEqual({});
    expect(parseCart('[1,2]')).toEqual({});
    expect(parseCart(null)).toEqual({});
  });
});

import { describe, expect, it } from 'vitest';
import { compareFigures, isFigureColumn } from '../upgrade/figures';

/** The comparison behind the "Upgrade from the latest release" CI job. */

describe('which columns are figures', () => {
  it('counts money and amounts of goods, not ids or versions', () => {
    for (const column of ['amount_cents', 'unit_price_cents', 'amount', 'on_hand', 'quantity']) {
      expect(isFigureColumn(column), column).toBe(true);
    }
    for (const column of ['counted_amount', 'sold_amount', 'given_amount', 'damaged_amount']) {
      expect(isFigureColumn(column), column).toBe(true);
    }
    for (const column of ['id', 'shop_id', 'version', 'sort_order', 'failed_count']) {
      expect(isFigureColumn(column), column).toBe(false);
    }
  });
});

describe('comparing figures across an upgrade', () => {
  const before = {
    'expenses.rows': '8',
    'expenses.amount_cents': '57500',
    'revenue_audit.rows': '83',
  };

  it('passes when nothing moved, and allows new figures', () => {
    expect(compareFigures(before, { ...before, 'new_table.rows': '0' })).toEqual([]);
  });

  it('names a changed amount, a lost row and a lost table', () => {
    expect(
      compareFigures(
        { ...before, 'gone.rows': '1' },
        { ...before, 'expenses.rows': '7', 'expenses.amount_cents': '4017500' },
      ),
    ).toEqual([
      'expenses.rows was 8 and is 7 after the upgrade.',
      'expenses.amount_cents was 57500 and is 4017500 after the upgrade.',
      'gone.rows was 1 and is gone after the upgrade.',
    ]);
  });

  it('lets the audit trail grow but never shrink', () => {
    expect(compareFigures(before, { ...before, 'revenue_audit.rows': '90' })).toEqual([]);
    expect(compareFigures(before, { ...before, 'revenue_audit.rows': '80' })).toEqual([
      'revenue_audit.rows was 83 and is 80 after the upgrade.',
    ]);
  });

  it('lets go of the licence tables migration 0034 dropped, and of nothing else', () => {
    const before = { 'licences.rows': '2', 'install_identity.rows': '1', 'expenses.rows': '4' };
    expect(compareFigures(before, { 'expenses.rows': '4' })).toEqual([]);
    expect(compareFigures(before, {})).toEqual([
      'expenses.rows was 4 and is gone after the upgrade.',
    ]);
  });
});

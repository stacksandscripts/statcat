import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CorrectableEntry } from '@/lib/corrections/entries';
import type { EntryKind } from '@/lib/corrections/kinds';
import type { FieldSpec } from '@/lib/corrections/fields';
import { form, redirectOf, request, reset, signIn } from './harness';

vi.mock('next/cache', () => import('./harness'));
vi.mock('next/navigation', () => import('./harness'));
vi.mock('@/lib/auth/current', () => import('./harness'));
vi.mock('@/lib/shops/current', () => import('./harness'));
vi.mock('@/lib/features', () => import('./harness'));
vi.mock('@/lib/revenue/mutations');
vi.mock('@/lib/corrections/entries', () => ({ loadCorrectable: vi.fn() }));
vi.mock('@/lib/revenue/lines', () => ({ listRevenueLines: vi.fn(async () => []) }));
// The business's money format and ounce, as an install that has saved none.
vi.mock('@/lib/settings/business', async () => {
  const { defaultSettings } = await import('@/lib/settings/options');
  return { getBusinessSettings: vi.fn(async () => defaultSettings('America/New_York')) };
});

const mutations = await import('@/lib/revenue/mutations');
const { loadCorrectable } = await import('@/lib/corrections/entries');
const { listRevenueLines } = await import('@/lib/revenue/lines');
const errors = await import('@/lib/revenue/errors');
const actions = await import('@/app/corrections/actions');

/**
 * Correcting and voiding (app/corrections/actions.ts). The entry is reloaded
 * here rather than trusted from the form, so loadCorrectable is the stand-in;
 * what it returns is shaped like the real thing (lib/corrections/entries.ts,
 * tested against the database).
 */

const PRIOR = {};
const DATE = '2090-03-04';

function field(name: string, value: string, type: FieldSpec['type'] = 'text'): FieldSpec {
  return { name, label: name, type, value };
}

function entry(kind: EntryKind, fields: FieldSpec[], extra: Partial<CorrectableEntry> = {}) {
  return {
    kind,
    id: 42,
    version: 3,
    businessDate: DATE,
    title: kind,
    fields,
    voidEffect: '',
    closedBecause: null,
    ...extra,
  } satisfies CorrectableEntry;
}

/**
 * For each kind: the entry as recorded, a correction that changes it, one
 * that the schema refuses, the mutation it reaches, and where it lands.
 */
const CASES: {
  kind: EntryKind;
  fields: FieldSpec[];
  valid: Record<string, string>;
  invalid: Record<string, string>;
  mutation: keyof typeof mutations;
  home: string;
}[] = [
  {
    kind: 'counter',
    fields: [field('amount', '10.00', 'money'), field('notes', '')],
    valid: { amount: '12', notes: '' },
    invalid: { amount: '-1', notes: '' },
    mutation: 'correctCounterRevenue',
    home: `/days/${DATE}`,
  },
  {
    kind: 'expense',
    fields: [field('amount', '10.00', 'money'), field('categoryId', '3'), field('payeeId', '9')],
    valid: { amount: '11', categoryId: '3', payeeId: '9' },
    invalid: { amount: '0', categoryId: '3', payeeId: '9' },
    mutation: 'correctExpense',
    home: `/days/${DATE}`,
  },
  {
    kind: 'bulk-sale',
    fields: [
      field('productId', '5'),
      field('sizeId', '3'),
      field('quantity', '1', 'integer'),
      field('unitPrice', '100.00', 'money'),
    ],
    valid: { productId: '5', sizeId: '3', quantity: '2', unitPrice: '100' },
    invalid: { productId: '5', sizeId: '3', quantity: '0', unitPrice: '100' },
    mutation: 'correctBulkSale',
    home: `/days/${DATE}`,
  },
  {
    kind: 'credit-sale',
    fields: [field('productId', '5'), field('quantity', '1', 'integer')],
    valid: {
      buyerId: '4',
      productId: '5',
      sizeId: '3',
      quantity: '2',
      unitPrice: '100',
      dueDate: '',
    },
    invalid: {
      buyerId: '4',
      productId: '5',
      sizeId: '3',
      quantity: '2',
      unitPrice: '100',
      dueDate: '2090-01-01',
    },
    mutation: 'correctDeferredSale',
    home: '/deferred',
  },
  {
    kind: 'credit-payment',
    fields: [field('amount', '10.00', 'money')],
    valid: { amount: '5' },
    invalid: { amount: 'lots' },
    mutation: 'correctDeferredPayment',
    home: `/days/${DATE}`,
  },
  {
    kind: 'cash-loan',
    fields: [field('principal', '100.00', 'money')],
    valid: { buyerId: '4', principal: '150', interest: '', dueDate: '' },
    invalid: { buyerId: '4', principal: '150', interest: '', dueDate: '2089-01-01' },
    mutation: 'correctCashLoan',
    home: '/loans',
  },
  {
    kind: 'loan-repayment',
    fields: [field('amount', '10.00', 'money')],
    valid: { amount: '20' },
    invalid: { amount: '0' },
    mutation: 'correctLoanRepayment',
    home: '/loans',
  },
  {
    kind: 'stock',
    fields: [field('amount', '500')],
    valid: { amount: '450' },
    invalid: { amount: '4.12345' },
    mutation: 'correctStockMovement',
    home: '/stock',
  },
  {
    kind: 'pack',
    fields: [field('actualQuantity', '4', 'integer')],
    valid: {
      productId: '7',
      sizeId: '3',
      expectedQuantity: '4',
      actualQuantity: '3',
    },
    invalid: {
      productId: '7',
      sizeId: '3',
      expectedQuantity: '4',
      actualQuantity: '-1',
    },
    mutation: 'correctPackReceipt',
    home: '/deliveries',
  },
];

function correction(kind: EntryKind, fields: Record<string, string>, reason = 'typo on the day') {
  return form({ kind, id: '42', version: '3', reason, ...fields });
}

beforeEach(() => {
  reset();
  vi.clearAllMocks();
  vi.mocked(listRevenueLines).mockResolvedValue([]);
});

describe('correctEntryAction', () => {
  it.each(CASES.map((c, i) => [`${c.kind} #${i}`, c] as const))(
    'corrects a %s and goes back to where it lives',
    async (_name, c) => {
      signIn('admin');
      vi.mocked(loadCorrectable).mockResolvedValue(entry(c.kind, c.fields));

      const target = await redirectOf(
        actions.correctEntryAction(PRIOR, correction(c.kind, c.valid)),
      );

      expect(target).toBe(`${c.home}?done=corrected&entry=${c.kind}`);
      expect(mutations[c.mutation]).toHaveBeenCalledTimes(1);
      expect(request.revalidated).toEqual([
        c.home,
        '/stock',
        `/days/${DATE}`,
        '/corrections',
        '/reports',
        '/',
      ]);
    },
  );

  it.each(CASES.map((c, i) => [`${c.kind} #${i}`, c] as const))(
    'turns a %s the schema refuses into field messages, saving nothing',
    async (_name, c) => {
      signIn('admin');
      vi.mocked(loadCorrectable).mockResolvedValue(entry(c.kind, c.fields));
      const result = await actions.correctEntryAction(PRIOR, correction(c.kind, c.invalid));
      expect(Object.keys(result.fieldErrors ?? {})).not.toHaveLength(0);
      expect(mutations[c.mutation]).not.toHaveBeenCalled();
    },
  );

  it('passes the reason, the version opened at, and the reloaded date', async () => {
    const admin = signIn('admin');
    vi.mocked(loadCorrectable).mockResolvedValue(
      entry('counter', [field('amount', '10.00', 'money')]),
    );
    await redirectOf(actions.correctEntryAction(PRIOR, correction('counter', { amount: '12' })));
    expect(mutations.correctCounterRevenue).toHaveBeenCalledWith(
      admin,
      1,
      42,
      3,
      1200,
      null,
      DATE,
      [],
      'typo on the day',
    );
    // Reloaded from the session's shop, with the viewer's right to see pay.
    expect(loadCorrectable).toHaveBeenCalledWith(1, 'counter', 42, { seesPay: false });
  });

  it('corrects a shop that counts in lines by its lines', async () => {
    signIn('owner');
    vi.mocked(listRevenueLines).mockResolvedValue([{ id: 7, name: 'Till' }] as never);
    vi.mocked(loadCorrectable).mockResolvedValue(
      entry('counter', [field('line-7', '10.00', 'money')]),
    );
    const bad = await actions.correctEntryAction(PRIOR, correction('counter', { 'line-7': 'x' }));
    expect(bad.fieldErrors).toEqual({ 'line-7': expect.stringMatching(/^Till: /) });

    await redirectOf(actions.correctEntryAction(PRIOR, correction('counter', { 'line-7': '15' })));
    const call = vi.mocked(mutations.correctCounterRevenue).mock.calls[0]!;
    expect(call[4]).toBe(1500);
    expect(call[7]).toEqual([{ lineId: 7, amountCents: 1500 }]);
    expect(loadCorrectable).toHaveBeenCalledWith(1, 'counter', 42, { seesPay: true });
  });

  it('is refused to a member, and to a form from the other shop', async () => {
    signIn('member');
    expect((await actions.correctEntryAction(PRIOR, correction('counter', {}))).error).toBe(
      'Only an administrator or the owner can correct an entry.',
    );
    signIn('admin');
    expect((await actions.correctEntryAction(PRIOR, form({}, '2'))).error).toMatch(/South/);
    expect(loadCorrectable).not.toHaveBeenCalled();
  });

  it('cannot find an unknown kind, a bad id, or an entry missing from this shop', async () => {
    signIn('admin');
    const notFound = { error: 'That entry could not be found. Nothing was saved.' };
    expect(
      await actions.correctEntryAction(PRIOR, form({ kind: 'invoice', id: '1', reason: 'xyz' })),
    ).toEqual(notFound);
    expect(
      await actions.correctEntryAction(PRIOR, form({ kind: 'counter', id: '-1', reason: 'xyz' })),
    ).toEqual(notFound);
    vi.mocked(loadCorrectable).mockResolvedValue(null);
    expect(await actions.correctEntryAction(PRIOR, correction('counter', {}))).toEqual(notFound);
  });

  it('says why a voided or written-off entry cannot be changed', async () => {
    signIn('admin');
    vi.mocked(loadCorrectable).mockResolvedValue(
      entry('counter', [], { closedBecause: 'This entry has been voided.' }),
    );
    expect(await actions.correctEntryAction(PRIOR, correction('counter', {}))).toEqual({
      error: 'This entry has been voided.',
    });
  });

  it('asks for a reason, and refuses a correction that changes nothing', async () => {
    signIn('admin');
    vi.mocked(loadCorrectable).mockResolvedValue(
      entry('counter', [field('amount', '10.00', 'money')]),
    );
    const noReason = await actions.correctEntryAction(
      PRIOR,
      correction('counter', { amount: '12' }, ''),
    );
    expect(noReason.fieldErrors?.reason).toMatch(/short reason/);
    // "10" is the same amount as "10.00".
    expect(
      await actions.correctEntryAction(PRIOR, correction('counter', { amount: '10' })),
    ).toEqual({ error: 'Nothing has changed, so there is nothing to correct.' });
  });

  it.each([
    [() => new errors.CorrectionRefusedError('Not like that.'), /^Not like that\.$/],
    [() => new errors.EntryInAnotherShopError(), /./],
    [() => new errors.LedgerRefusalError('insufficient_stock'), /not enough/],
    [
      () => new errors.ConcurrentEditError(),
      /so nothing was saved\. Reload the page to see their version/,
    ],
    [() => new errors.ClosedPeriodError(DATE), /can reopen it under Periods/],
  ])('explains a refusal (%#) and stays on the page', async (make, message) => {
    signIn('admin');
    vi.mocked(loadCorrectable).mockResolvedValue(entry('stock', [field('amount', '500')]));
    vi.mocked(mutations.correctStockMovement).mockRejectedValueOnce(make());
    const result = await actions.correctEntryAction(PRIOR, correction('stock', { amount: '1' }));
    expect(result.error).toMatch(message);
    expect(request.revalidated).toEqual([]);
  });

  it('lets an unexpected failure through', async () => {
    signIn('admin');
    vi.mocked(loadCorrectable).mockResolvedValue(entry('stock', [field('amount', '500')]));
    vi.mocked(mutations.correctStockMovement).mockRejectedValueOnce(new Error('boom'));
    await expect(
      actions.correctEntryAction(PRIOR, correction('stock', { amount: '1' })),
    ).rejects.toThrow('boom');
  });
});

describe('voidEntryAction', () => {
  it('voids the entry in its own table and goes back to where it lived', async () => {
    const admin = signIn('admin');
    vi.mocked(loadCorrectable).mockResolvedValue(entry('credit-payment', []));
    const target = await redirectOf(
      actions.voidEntryAction(PRIOR, correction('credit-payment', {}, 'entered twice')),
    );
    expect(target).toBe(`/days/${DATE}?done=voided&entry=credit-payment`);
    expect(mutations.voidRow).toHaveBeenCalledWith(
      admin,
      1,
      'deferred_payments',
      42,
      3,
      'entered twice',
      DATE,
    );
  });

  it('is refused to a member and to the other shop, and asks for a reason', async () => {
    signIn('member');
    expect((await actions.voidEntryAction(PRIOR, correction('pack', {}))).error).toBe(
      'Only an administrator or the owner can void an entry.',
    );
    signIn('admin');
    expect((await actions.voidEntryAction(PRIOR, form({}, '2'))).error).toMatch(/South/);
    vi.mocked(loadCorrectable).mockResolvedValue(entry('pack', []));
    expect(
      (await actions.voidEntryAction(PRIOR, correction('pack', {}, ''))).fieldErrors?.reason,
    ).toBeDefined();
    expect(mutations.voidRow).not.toHaveBeenCalled();
  });

  it('cannot void what it cannot find, nor a form without a usable version', async () => {
    signIn('admin');
    vi.mocked(loadCorrectable).mockResolvedValue(null);
    expect((await actions.voidEntryAction(PRIOR, correction('pack', {}))).error).toMatch(
      /could not be found/,
    );
    vi.mocked(loadCorrectable).mockResolvedValue(entry('pack', []));
    expect(
      await actions.voidEntryAction(
        PRIOR,
        form({ kind: 'pack', id: '42', version: 'x', reason: 'duplicate' }),
      ),
    ).toEqual({
      error: 'This page is out of date, so nothing was saved. Reload it and try again.',
    });
  });

  it('explains a refusal from the ledger', async () => {
    signIn('admin');
    vi.mocked(loadCorrectable).mockResolvedValue(entry('credit-sale', []));
    vi.mocked(mutations.voidRow).mockRejectedValueOnce(
      new errors.LedgerRefusalError('sale_has_payments'),
    );
    expect((await actions.voidEntryAction(PRIOR, correction('credit-sale', {}))).error).toBe(
      new errors.LedgerRefusalError('sale_has_payments').message,
    );
  });
});

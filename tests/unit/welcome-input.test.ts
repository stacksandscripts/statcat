import { describe, expect, it } from 'vitest';
import { parseWelcome, rowsOf, stepOfField } from '@/lib/setup/welcome-input';

/** Invented values only. */
const CODE = 'ABCD-EFGH-JK23';
const PASSWORD = 'invented-correct-horse-42';

function form(overrides: Record<string, string | null> = {}): FormData {
  const values: Record<string, string | null> = {
    code: CODE,
    businessName: 'Hollow Pine Provisions',
    businessCurrency: 'CAD',
    businessTimezone: 'America/Toronto',
    ownerName: 'Ari Example',
    ownerEmail: 'ari@example.test',
    ownerPassword: PASSWORD,
    ownerPasswordConfirm: PASSWORD,
    'shop-0-name': 'Harbour Street',
    'shop-0-lines': 'Front till\n\nBack till\n',
    'feature-packs': 'on',
    'feature-stock': 'on',
    'feature-credit': 'on',
    'feature-loans': 'on',
    categories: 'Rent\nSupplies',
    ...overrides,
  };
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) if (value !== null) data.set(key, value);
  return data;
}

function refused(data: FormData, reserved: string[] = []) {
  const result = parseWelcome(data, reserved);
  if (result.ok) throw new Error('expected a refusal');
  return result;
}

describe('parseWelcome', () => {
  it('reads a complete setup', () => {
    const result = parseWelcome(form());
    expect(result).toEqual({
      ok: true,
      input: {
        code: 'ABCDEFGHJK23',
        business: { name: 'Hollow Pine Provisions', currency: 'CAD', timezone: 'America/Toronto' },
        owner: { name: 'Ari Example', email: 'ari@example.test', password: PASSWORD },
        shops: [{ name: 'Harbour Street', lines: ['Front till', 'Back till'] }],
        features: { packs: true, stock: true, credit: true, loans: true },
        categories: ['Rent', 'Supplies'],
        payCategory: null,
        stockCategories: [],
      },
    });
  });

  it('reads the category staff pay is filed under, adding it when it is not listed', () => {
    const listed = parseWelcome(form({ categories: 'Rent\nWages', payCategory: ' wages ' }));
    expect(listed.ok && listed.input.categories).toEqual(['Rent', 'Wages']);
    expect(listed.ok && listed.input.payCategory).toBe('wages');

    const added = parseWelcome(form({ payCategory: 'Staff pay' }));
    expect(added.ok && added.input.categories).toEqual(['Rent', 'Supplies', 'Staff pay']);
    expect(added.ok && added.input.payCategory).toBe('Staff pay');

    expect(refused(form({ payCategory: 'Bad debt' }), ['Bad debt']).fieldErrors).toHaveProperty(
      'payCategory',
    );
  });

  it('reads the categories stock bought is filed under, adding any not listed', () => {
    const listed = parseWelcome(
      form({ categories: 'Rent\nIngredients', stockCategories: 'Ingredients\n Drinks ' }),
    );
    expect(listed.ok && listed.input.categories).toEqual(['Rent', 'Ingredients', 'Drinks']);
    expect(listed.ok && listed.input.stockCategories).toEqual(['Ingredients', 'Drinks']);

    // Staff pay is not stock, and neither is a category the install keeps.
    expect(
      refused(form({ categories: 'Wages', payCategory: 'Wages', stockCategories: 'wages' }))
        .fieldErrors,
    ).toHaveProperty('stockCategories');
    expect(refused(form({ stockCategories: 'Bad debt' }), ['Bad debt']).fieldErrors).toHaveProperty(
      'stockCategories',
    );
  });

  it('switches off each feature whose box was left unticked', () => {
    const result = parseWelcome(form({ 'feature-packs': null, 'feature-loans': null }));
    expect(result.ok && result.input.features).toEqual({
      packs: false,
      stock: true,
      credit: true,
      loans: false,
    });
    const none = parseWelcome(
      form({
        'feature-packs': null,
        'feature-stock': null,
        'feature-credit': null,
        'feature-loans': null,
      }),
    );
    expect(none.ok && none.input.features).toEqual({
      packs: false,
      stock: false,
      credit: false,
      loans: false,
    });
  });

  it('refuses Credit without Products & stock, on the features step', () => {
    const result = refused(form({ 'feature-stock': null }));
    expect(result.step).toBe('features');
    expect(result.fieldErrors['feature-credit']).toMatch(/Credit needs Products & stock/);
  });

  it('refuses Packs without Products & stock, pointing at the Delivery checks box', () => {
    const result = refused(form({ 'feature-stock': null, 'feature-credit': null }));
    expect(result.step).toBe('features');
    expect(result.fieldErrors['feature-packs']).toMatch(/Delivery checks need Products & stock/);
    expect(result.fieldErrors['feature-credit']).toBeUndefined();
  });

  it('takes several shops, and none of the optional lists', () => {
    const data = form({ categories: '', 'shop-0-lines': '' });
    data.set('shop-1-name', 'Mill Lane');
    data.set('shop-1-lines', '');
    const result = parseWelcome(data);
    expect(result.ok && result.input.shops).toEqual([
      { name: 'Harbour Street', lines: [] },
      { name: 'Mill Lane', lines: [] },
    ]);
    expect(result.ok && result.input.categories).toEqual([]);
  });

  it('skips a shop left entirely empty', () => {
    const data = form();
    data.set('shop-1-name', '  ');
    data.set('shop-1-lines', '');
    const result = parseWelcome(data);
    expect(result.ok && result.input.shops).toHaveLength(1);
  });

  it('needs at least one shop', () => {
    const result = refused(form({ 'shop-0-name': '', 'shop-0-lines': '' }));
    expect(result.step).toBe('shops');
    expect(result.fieldErrors['shop-0-name']).toMatch(/Add the shop/);
  });

  it('refuses a shop with lines but no name', () => {
    const result = refused(form({ 'shop-0-name': '' }));
    expect(result.fieldErrors['shop-0-name']).toMatch(/name/);
  });

  it('refuses two shops with one name, whatever the case', () => {
    const data = form();
    data.set('shop-1-name', 'harbour  street');
    const result = refused(data);
    expect(result.fieldErrors['shop-1-name']).toMatch(/already a shop called Harbour Street/);
  });

  it('refuses a line listed twice rather than merging it', () => {
    const result = refused(form({ 'shop-0-lines': 'Front till\nfront TILL' }));
    expect(result.fieldErrors['shop-0-lines']).toMatch(/listed twice/);
  });

  it('refuses a category listed twice, or one the install keeps for itself', () => {
    expect(refused(form({ categories: 'Rent\nrent' })).fieldErrors.categories).toMatch(/twice/);
    const taken = refused(form({ categories: 'Bad Debt' }), ['Bad debt']);
    expect(taken.step).toBe('categories');
    expect(taken.fieldErrors.categories).toMatch(/keeps for itself/);
  });

  it('refuses a code that cannot be one, on the code step', () => {
    const result = refused(form({ code: 'nope' }));
    expect(result.step).toBe('code');
  });

  it('refuses a currency or timezone not on the lists', () => {
    const result = refused(form({ businessCurrency: 'JPY', businessTimezone: 'Mars/Olympus' }));
    expect(result.step).toBe('business');
    expect(Object.keys(result.fieldErrors).sort()).toEqual([
      'businessCurrency',
      'businessTimezone',
    ]);
  });

  it('refuses a weak password, or one that is the business’s or a shop’s name', () => {
    expect(refused(form({ ownerPassword: 'short', ownerPasswordConfirm: 'short' })).step).toBe(
      'owner',
    );
    const named = refused(
      form({ ownerPassword: 'Harbour Street 7', ownerPasswordConfirm: 'Harbour Street 7' }),
    );
    expect(named.fieldErrors.ownerPassword).toMatch(/name of the business or a shop/);
  });

  it('refuses passwords that do not match', () => {
    const result = refused(form({ ownerPasswordConfirm: `${PASSWORD}!` }));
    expect(result.fieldErrors.ownerPasswordConfirm).toMatch(/do not match/);
  });

  it('sends back to the earliest step with a refusal', () => {
    const result = refused(form({ businessName: '', categories: 'Rent\nRent' }));
    expect(result.step).toBe('business');
    expect(Object.keys(result.fieldErrors).sort()).toEqual(['businessName', 'categories']);
  });

  it('caps the shops, lines and categories setup takes', () => {
    const data = form();
    for (let n = 1; n < 9; n += 1) data.set(`shop-${n}-name`, `Invented ${n}`);
    expect(refused(data).fieldErrors['shop-0-name']).toMatch(/at most 8/);
    const lines = Array.from({ length: 13 }, (_, n) => `Line ${n}`).join('\n');
    expect(refused(form({ 'shop-0-lines': lines })).fieldErrors['shop-0-lines']).toMatch(/12/);
    const categories = Array.from({ length: 41 }, (_, n) => `Category ${n}`).join('\n');
    expect(refused(form({ categories })).fieldErrors.categories).toMatch(/40/);
  });
});

describe('rowsOf', () => {
  it('is one entry per row, tidied, with blank rows skipped', () => {
    expect(rowsOf('  Rent \r\n\n  Shop   supplies\n')).toEqual(['Rent', 'Shop supplies']);
  });
});

describe('stepOfField', () => {
  it('knows which step each field is on', () => {
    expect(stepOfField('code')).toBe('code');
    expect(stepOfField('businessTimezone')).toBe('business');
    expect(stepOfField('ownerPasswordConfirm')).toBe('owner');
    expect(stepOfField('shop-3-lines')).toBe('shops');
    expect(stepOfField('feature-credit')).toBe('features');
    expect(stepOfField('categories')).toBe('categories');
  });
});

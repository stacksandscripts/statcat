import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  deferredSaleInput,
  productInput,
  productSizeInput,
  productTypeInput,
  stockAdjustmentInput,
  stockTransferInput,
  stockReceiptInput,
  bulkSaleInput,
} from '@/lib/revenue/schemas';
import {
  amountOfSale,
  amountText,
  amountUnitWord,
  costBasis,
  costPer,
  costUnitSymbol,
  fromBaseAmount,
  isMeasured,
  unitsOf,
  gramsPerPound,
  milligramsPer,
  toBaseAmount,
  goodsLabel,
  productLabel,
  sizeOptionsFor,
  sizeText,
  unitCostCents,
  weighedPrice,
} from '@/lib/products';

/**
 * Products, their types and sizes (migrations 0034 and 0001), the parts that
 * need no database: what one item costs, how amounts are written, and what
 * the forms accept. Every figure is invented.
 */

describe('what one item costs', () => {
  it('prices a weight as its share of the pound', () => {
    expect(gramsPerPound(28)).toBe(448);
    // An invented cost of 1,000.00 a pound.
    expect(unitCostCents(100_000, 'weight', 448, 28)).toBe(100_000);
    expect(unitCostCents(100_000, 'weight', 224, 28)).toBe(50_000);
    expect(unitCostCents(100_000, 'weight', '112.000', 28)).toBe(25_000);
  });

  it('weighs a pound by the business’s ounce: 448 g at 28, 453.6 g at 28.35', () => {
    // Exactly 453.6, not 16 × 28.35 in floating point (453.59999999999997).
    expect(gramsPerPound(28.35)).toBe(453.6);
    expect(costBasis('weight', 28.35)).toBe(453.6);
    // A true pound and its quarter, at an invented 1,000.00 a pound.
    expect(unitCostCents(100_000, 'weight', '453.600', 28.35)).toBe(100_000);
    expect(unitCostCents(100_000, 'weight', '113.4', 28.35)).toBe(25_000);
    // A trade pound is a little under a true one.
    expect(unitCostCents(100_000, 'weight', 448, 28.35)).toBe(98_765);
  });

  it('rounds to the cent when a pound does not divide evenly', () => {
    // 1,000.01 a pound: a quarter is 250.0025, which is 250.00.
    expect(unitCostCents(100_001, 'weight', 112, 28)).toBe(25_000);
    expect(unitCostCents(100_003, 'weight', 112, 28)).toBe(25_001);
  });

  it('prices a counted product per unit, whatever a pound weighs', () => {
    // A candle that cost the shop 140.00 each.
    expect(unitCostCents(14_000, 'count', 1, 28)).toBe(14_000);
    expect(unitCostCents(14_000, 'count', '1.000', 28.35)).toBe(14_000);
    expect(costBasis('count', 28.35)).toBe(1);
    expect(costBasis('weight', 28)).toBe(448);
    expect(costPer('count')).toBe('unit');
    expect(costPer('weight')).toBe('pound');
  });
});

describe('how a product and its stock are written', () => {
  it('names a product by brand, name and type', () => {
    expect(
      productLabel({ brandName: 'Killco', varietyName: 'Test Name', typeName: 'Candle' }),
    ).toBe('Killco · Test Name (Candle)');
  });

  it('names a line by its variant, if it has one', () => {
    const tee = { brandName: 'Invented Label', varietyName: 'Plain Tee', typeName: 'Shirt' };
    expect(goodsLabel({ ...tee, variantLabel: 'M / Red' })).toBe(
      'Invented Label · Plain Tee (Shirt) · M / Red',
    );
    expect(goodsLabel({ ...tee, variantLabel: null })).toBe('Invented Label · Plain Tee (Shirt)');
  });

  const TRADE = { locale: 'en-US', gramsPerOunce: 28 } as const;
  const TRUE = { locale: 'en-US', gramsPerOunce: 28.35 } as const;

  it('writes grams with whole pounds, and units as units, never mixed', () => {
    expect(amountText(1344, 'weight', TRADE)).toBe('1,344 g (3 lb)');
    expect(amountText(1300, 'weight', TRADE)).toBe('1,300 g');
    expect(amountText(12, 'count', TRADE)).toBe('12 units');
    expect(amountText(1, 'count', TRADE)).toBe('1 unit');
  });

  it('counts whole pounds by the business’s ounce', () => {
    expect(amountText(1360.8, 'weight', TRUE)).toBe('1,360.8 g (3 lb)');
    // Three trade pounds are not three true ones.
    expect(amountText(1344, 'weight', TRUE)).toBe('1,344 g');
  });

  it('groups thousands as the business’s locale does', () => {
    expect(amountText(123_456, 'count', { locale: 'en-IN', gramsPerOunce: 28 })).toBe(
      '1,23,456 units',
    );
  });

  it('offers sizes with their amount, and "Each" alone', () => {
    expect(sizeText({ label: 'QP', amount: 112 }, 'weight', TRADE)).toBe('QP (112 g)');
    expect(sizeText({ label: 'QP', amount: 113.4 }, 'weight', TRUE)).toBe('QP (113.4 g)');
    expect(sizeText({ label: 'Each', amount: 1 }, 'count', TRADE)).toBe('Each');
  });

  it("offers a type's active sizes, and the one a correction was made with", () => {
    const size = (id: number, isActive: boolean) => ({
      id,
      label: `S${id}`,
      amount: id,
      isActive,
      version: 1,
    });
    const type = { sizes: [size(1, true), size(2, false), size(3, true)] };
    expect(sizeOptionsFor(type).map((each) => each.id)).toEqual([1, 3]);
    expect(sizeOptionsFor(type, 2).map((each) => each.id)).toEqual([1, 2, 3]);
    expect(sizeOptionsFor(undefined)).toEqual([]);
  });

  it('works out the stock a sale uses from its size and quantity', () => {
    expect(amountOfSale(112, '3')).toBe(336);
    expect(amountOfSale(1, '5')).toBe(5);
    expect(amountOfSale(112, '1.5')).toBeNull();
    expect(amountOfSale(undefined, '1')).toBeNull();
  });
});

describe('a new sale names a product and a size', () => {
  const sale = {
    businessDate: '2026-03-01',
    quantity: '1',
    unitPriceCents: '300.00',
    idempotencyKey: randomUUID(),
  };

  it('refuses a product sale without a product', () => {
    const result = bulkSaleInput.safeParse({ ...sale, sizeId: '3', brandName: 'B' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({
      path: ['productId'],
      message: 'Choose a product.',
    });
  });

  it('refuses the empty choice the selects start on', () => {
    expect(bulkSaleInput.safeParse({ ...sale, productId: '', sizeId: '3' }).success).toBe(false);
    expect(bulkSaleInput.safeParse({ ...sale, productId: '12', sizeId: '' }).success).toBe(false);
    expect(bulkSaleInput.safeParse({ ...sale, productId: '12', sizeId: '3' }).success).toBe(true);
  });

  it('takes a size by its id, not a label typed in', () => {
    // A crafted form cannot name a size the catalog does not hold.
    const result = bulkSaleInput.safeParse({ ...sale, productId: '12', sizeId: 'qp' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({ path: ['sizeId'], message: 'Choose a size.' });
  });

  it('refuses a credit sale without a product and a size', () => {
    const credit = { ...sale, buyerId: '1', dueDate: '' };
    expect(deferredSaleInput.safeParse(credit).success).toBe(false);
    expect(deferredSaleInput.safeParse({ ...credit, productId: '12' }).success).toBe(false);
    expect(deferredSaleInput.safeParse({ ...credit, productId: '12', sizeId: '3' }).success).toBe(
      true,
    );
  });
});

describe('adding a product type and its sizes', () => {
  it('needs a name and how it is sold', () => {
    expect(productTypeInput.parse({ name: ' Candle ', unitKind: 'count' })).toEqual({
      name: 'Candle',
      unitKind: 'count',
    });
    expect(productTypeInput.safeParse({ name: 'Candle', unitKind: 'length' }).success).toBe(false);
    expect(productTypeInput.safeParse({ name: ' ', unitKind: 'weight' }).success).toBe(false);
  });

  it('needs a size to have a label and more than nothing in it', () => {
    expect(productSizeInput.parse({ typeId: '2', label: ' QP ', amount: '112' })).toEqual({
      typeId: 2,
      label: 'QP',
      amount: '112',
    });
    expect(productSizeInput.safeParse({ typeId: '2', label: 'QP', amount: '0' }).success).toBe(
      false,
    );
    expect(productSizeInput.safeParse({ typeId: '2', label: 'QP', amount: '-1' }).success).toBe(
      false,
    );
    expect(productSizeInput.safeParse({ typeId: '2', label: '', amount: '112' }).success).toBe(
      false,
    );
  });
});

describe('adding a product', () => {
  it('leaves cost unset when it is left blank', () => {
    const parsed = productInput.parse({
      typeId: '4',
      brandName: ' B ',
      varietyName: 'S',
      costCents: '',
    });
    expect(parsed).toEqual({ typeId: 4, brandName: 'B', varietyName: 'S', costCents: null });
  });

  it('reads a cost typed as money', () => {
    expect(
      productInput.parse({ typeId: '4', brandName: 'B', varietyName: 'S', costCents: '1,250.50' })
        .costCents,
    ).toBe(125_050);
  });

  it('needs a type, a brand and a name', () => {
    const result = productInput.safeParse({ typeId: '', brandName: '', varietyName: '  ' });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path[0])).toEqual([
      'typeId',
      'brandName',
      'varietyName',
    ]);
  });
});

describe('stock in its own unit', () => {
  const receipt = {
    businessDate: '2026-03-01',
    productId: '3',
    costCents: '',
    idempotencyKey: randomUUID(),
  };

  it('receives a positive amount, to three decimals', () => {
    expect(stockReceiptInput.safeParse({ ...receipt, amount: '448' }).success).toBe(true);
    expect(stockReceiptInput.safeParse({ ...receipt, amount: '12.345' }).success).toBe(true);
    expect(stockReceiptInput.safeParse({ ...receipt, amount: '1.2345' }).success).toBe(false);
    expect(stockReceiptInput.safeParse({ ...receipt, amount: '0' }).success).toBe(false);
    expect(stockReceiptInput.safeParse({ ...receipt, amount: '-112' }).success).toBe(false);
    expect(stockReceiptInput.safeParse({ ...receipt, amount: 'a pound' }).success).toBe(false);
  });

  it('adjusts up or down, but never by nothing and never without a reason', () => {
    const adjustment = { ...receipt, reason: 'count', notes: 'Recount after delivery' };
    expect(stockAdjustmentInput.safeParse({ ...adjustment, amount: '-28' }).success).toBe(true);
    // Why, from the list (migration 0030), as well as what happened.
    expect(
      stockAdjustmentInput.safeParse({ ...adjustment, amount: '-28', reason: undefined }).success,
    ).toBe(false);
    expect(
      stockAdjustmentInput.safeParse({ ...adjustment, amount: '-28', reason: 'lost' }).success,
    ).toBe(false);
    expect(stockAdjustmentInput.safeParse({ ...adjustment, amount: '28' }).success).toBe(true);
    expect(stockAdjustmentInput.safeParse({ ...adjustment, amount: '0' }).success).toBe(false);
    expect(
      stockAdjustmentInput.safeParse({ ...adjustment, amount: '-28', notes: ' ' }).success,
    ).toBe(false);
  });

  it('moves a positive amount to a shop, never nothing and never nowhere', () => {
    const transfer = { ...receipt, toShopId: '2' };
    expect(stockTransferInput.safeParse({ ...transfer, amount: '12.5' }).success).toBe(true);
    expect(stockTransferInput.safeParse({ ...transfer, amount: '0' }).success).toBe(false);
    expect(stockTransferInput.safeParse({ ...transfer, amount: '-3' }).success).toBe(false);
    expect(stockTransferInput.safeParse({ ...transfer, amount: '1.2345' }).success).toBe(false);
    expect(stockTransferInput.safeParse({ ...transfer, toShopId: '', amount: '3' }).success).toBe(
      false,
    );
  });
});

describe('weight units: kilograms, ounces and pounds', () => {
  const TRADE = { locale: 'en-US', gramsPerOunce: 28 } as const;
  const TRUE = { locale: 'en-US', gramsPerOunce: 28.35 } as const;
  const KG = { unitKind: 'weight', measureUnit: 'kg', costUnit: 'kg' } as const;
  const LB = { unitKind: 'weight', measureUnit: 'lb', costUnit: 'lb' } as const;
  const OZ = { unitKind: 'weight', measureUnit: 'oz', costUnit: 'lb' } as const;
  const GRAMS_PER_KG = { unitKind: 'weight', measureUnit: 'g', costUnit: 'kg' } as const;

  it('weighs each unit in whole milligrams at the business ounce', () => {
    expect(milligramsPer('g', 28)).toBe(1_000);
    expect(milligramsPer('kg', 28)).toBe(1_000_000);
    expect(milligramsPer('oz', 28.35)).toBe(28_350);
    expect(milligramsPer('lb', 28.35)).toBe(453_600);
    expect(milligramsPer('lb', 28)).toBe(448_000);
  });

  it('turns a typed amount into exact grams', () => {
    expect(toBaseAmount('2500.5', KG, 28)).toBe('2500500.000');
    expect(toBaseAmount('0.001', KG, 28)).toBe('1.000');
    expect(toBaseAmount('-1.25', KG, 28)).toBe('-1250.000');
    expect(toBaseAmount('0.01', LB, 28.35)).toBe('4.536');
    expect(toBaseAmount('2.5', LB, 28)).toBe('1120.000');
    expect(toBaseAmount('0.1', OZ, 28.35)).toBe('2.835');
    expect(toBaseAmount('112', 'weight', 28)).toBe('112.000');
    expect(toBaseAmount('3', 'count', 28)).toBe('3');
  });

  it('refuses decimals its unit cannot hold exactly, rather than rounding', () => {
    expect(toBaseAmount('0.001', LB, 28.35)).toBeNull();
    expect(toBaseAmount('0.05', OZ, 28.35)).toBeNull();
    expect(toBaseAmount('1.0001', KG, 28)).toBeNull();
    expect(toBaseAmount('abc', KG, 28)).toBeNull();
    // Trailing zeros are not decimals that matter.
    expect(toBaseAmount('1.50', OZ, 28)).toBe('42.000');
  });

  it('shows recorded grams back in the unit they were typed in', () => {
    expect(fromBaseAmount('2500500.000', KG, 28)).toBe('2500.5');
    expect(fromBaseAmount(4.536, LB, 28.35)).toBe('0.01');
    expect(fromBaseAmount('2.835', OZ, 28.35)).toBe('0.1');
    expect(fromBaseAmount('112.000', 'weight', 28)).toBe('112');
    for (const typed of ['0.25', '12.75', '1000.01']) {
      const grams = toBaseAmount(typed, LB, 28.35)!;
      expect(fromBaseAmount(grams, LB, 28.35)).toBe(String(Number(typed)));
    }
  });

  it('writes amounts in the type’s unit', () => {
    expect(amountText(2_470_500, KG, TRADE)).toBe('2,470.5 kg');
    expect(amountText(1344, LB, TRADE)).toBe('3 lb');
    expect(amountText(70, OZ, TRADE)).toBe('2.5 oz');
    expect(amountText(2000, GRAMS_PER_KG, TRADE)).toBe('2,000 g (2 kg)');
    expect(sizeText({ label: 'Case', amount: 10_000 }, KG, TRADE)).toBe('Case (10 kg)');
    expect(sizeText({ label: 'Half', amount: 226.8 }, LB, TRUE)).toBe('Half (0.5 lb)');
    expect(amountUnitWord(KG)).toBe('Kilograms');
    expect(amountUnitWord('count')).toBe('Units');
  });

  it('costs a size by its share of the cost unit', () => {
    // An invented 3.20 a kilogram: a ten-kilogram case costs 32.00.
    expect(costPer(KG)).toBe('kilogram');
    expect(costBasis(KG, 28)).toBe(1000);
    expect(unitCostCents(320, KG, 10_000, 28)).toBe(3_200);
    // Grams shown, costed per kilogram: 250 g at 12.00 a kilogram is 3.00.
    expect(unitCostCents(1_200, GRAMS_PER_KG, 250, 28)).toBe(300);
    expect(costPer(OZ)).toBe('pound');
  });
});

describe('goods sold by their actual weight (migration 0006)', () => {
  const key = () => randomUUID();

  it('comes to the weight at the price per unit, half a cent and over rounded up', () => {
    // 1.37 kg at 8.99 a kilogram is 12.3163.
    expect(weighedPrice(1370, 899, 'kg', 28)).toEqual({ cents: 1232, exact: false });
    expect(weighedPrice(1005, 100, 'kg', 28)).toEqual({ cents: 101, exact: false }); // 100.5
    expect(weighedPrice(1004, 100, 'kg', 28)).toEqual({ cents: 100, exact: false }); // 100.4
    expect(weighedPrice(2000, 450, 'kg', 28)).toEqual({ cents: 900, exact: true });
  });

  it('weighs pounds and ounces at the business ounce', () => {
    // 2.35 lb is 1052.8 g at 28 g an ounce; at 4.99 a pound that is 11.7265.
    expect(weighedPrice(1052.8, 499, 'lb', 28).cents).toBe(1173);
    // Half a pound at the true ounce is 226.8 g: 2.495, so 2.50.
    expect(weighedPrice(226.8, 499, 'lb', 28.35).cents).toBe(250);
    expect(weighedPrice(28, 120, 'oz', 28)).toEqual({ cents: 120, exact: true });
  });

  it('is exact for the largest weight a sale holds', () => {
    // 99,999,999,999.999 g at 999.99 a kilogram is 9,999,899,999,999.9 cents.
    expect(weighedPrice('99999999999.999', 99_999, 'kg', 28)).toEqual({
      cents: 9_999_900_000_000,
      exact: false,
    });
  });

  it('is chosen in the size select, with a weight and a price per unit', () => {
    const parsed = bulkSaleInput.parse({
      businessDate: '2026-01-02',
      productId: '3',
      sizeId: 'weight',
      weight: '1.37',
      pricePerUnitCents: '8.99',
      idempotencyKey: key(),
    });
    expect(parsed).toMatchObject({
      sizeId: null,
      quantity: 1,
      unitPriceCents: null,
      weight: '1.37',
      pricePerUnitCents: 899,
    });
  });

  it('asks for the weight and the price per unit, and nothing else', () => {
    const result = bulkSaleInput.safeParse({
      businessDate: '2026-01-02',
      productId: '3',
      sizeId: 'weight',
      quantity: 'ignored',
      weight: '',
      pricePerUnitCents: '-1',
      idempotencyKey: key(),
    });
    expect(result.success).toBe(false);
    expect(result.error!.issues.map((issue) => issue.path[0]).sort()).toEqual([
      'pricePerUnitCents',
      'weight',
    ]);
  });

  it('refuses a weight of nothing, or one with more than three decimals', () => {
    for (const weight of ['0', '0.000', '1.2345', 'abc', '-1']) {
      const result = bulkSaleInput.safeParse({
        businessDate: '2026-01-02',
        productId: '3',
        sizeId: 'weight',
        weight,
        pricePerUnitCents: '1.00',
        idempotencyKey: key(),
      });
      expect(result.success, weight).toBe(false);
    }
  });

  it('prices a credit sale by weight above zero', () => {
    const result = deferredSaleInput.safeParse({
      businessDate: '2026-01-02',
      buyerId: '1',
      productId: '3',
      sizeId: 'weight',
      weight: '1',
      pricePerUnitCents: '0',
      dueDate: '',
      idempotencyKey: key(),
    });
    expect(result.success).toBe(false);
    expect(result.error!.issues[0]).toMatchObject({
      path: ['pricePerUnitCents'],
      message: 'Enter a price above zero.',
    });
  });
});

describe('volume units: millilitres, litres and fluid ounces (migration 0052)', () => {
  const ml = { unitKind: 'volume', measureUnit: 'ml', costUnit: 'l' } as const;
  const litres = { unitKind: 'volume', measureUnit: 'l', costUnit: 'l' } as const;
  const floz = { unitKind: 'volume', measureUnit: 'floz', costUnit: 'floz' } as const;
  const format = { locale: 'en-US', gramsPerOunce: 28 } as const;

  it('is a measured kind of its own, with its own units', () => {
    expect(isMeasured('volume')).toBe(true);
    expect(isMeasured('count')).toBe(false);
    expect(unitsOf('volume').map((unit) => unit.value)).toEqual(['ml', 'l', 'floz']);
    expect(unitsOf('weight').map((unit) => unit.value)).toEqual(['g', 'kg', 'oz', 'lb']);
    expect(unitsOf('count')).toEqual([]);
  });

  it('accepts a volume type, and only units of volume for it', () => {
    expect(productTypeInput.parse({ name: 'Olive oil', unitKind: 'volume' })).toEqual({
      name: 'Olive oil',
      unitKind: 'volume',
    });
    expect(
      productTypeInput.safeParse({
        name: 'Olive oil',
        unitKind: 'volume',
        measureUnit: 'floz',
        costUnit: 'l',
      }).success,
    ).toBe(true);
    expect(
      productTypeInput.safeParse({ name: 'Olive oil', unitKind: 'volume', costUnit: 'lb' }).success,
    ).toBe(false);
    expect(
      productTypeInput.safeParse({ name: 'Coffee', unitKind: 'weight', measureUnit: 'ml' }).success,
    ).toBe(false);
  });

  it('keeps stock in millilitres, a US fluid ounce being 29.57 ml', () => {
    // The ounce setting is for weight; it changes nothing here.
    expect(milligramsPer('ml', 28)).toBe(1000);
    expect(milligramsPer('l', 28.35)).toBe(1_000_000);
    expect(milligramsPer('floz', 28)).toBe(29_570);
    expect(milligramsPer('floz', 28.35)).toBe(29_570);
    expect(toBaseAmount('0.75', litres, 28)).toBe('750.000');
    expect(toBaseAmount('1.5', floz, 28)).toBe('44.355');
    // A hundredth of a fluid ounce is not whole microlitres: refused, not rounded.
    expect(toBaseAmount('1.55', floz, 28)).toBeNull();
    expect(fromBaseAmount(44.355, floz, 28)).toBe('1.5');
    expect(fromBaseAmount(750, litres, 28)).toBe('0.75');
  });

  it('writes amounts in millilitres, litres or fl oz', () => {
    expect(amountText(2000, ml, format)).toBe('2,000 ml (2 L)');
    expect(amountText(1250, ml, format)).toBe('1,250 ml');
    expect(amountText(2250, litres, format)).toBe('2.25 L');
    expect(amountText(44.355, floz, format)).toBe('1.5 fl oz');
    expect(sizeText({ label: 'Bottle', amount: 750 }, ml, format)).toBe('Bottle (750 ml)');
    expect(sizeText({ label: 'Bottle', amount: 750 }, litres, format)).toBe('Bottle (0.75 L)');
    expect(amountUnitWord(floz)).toBe('Fluid ounces');
    expect(costPer(ml)).toBe('litre');
    expect(costUnitSymbol(ml)).toBe('L');
    expect(costUnitSymbol({ unitKind: 'volume' })).toBe('L');
  });

  it('costs and prices by the litre or the fluid ounce', () => {
    // $20.00 a litre: a 750 ml bottle costs $15.00.
    expect(unitCostCents(20_00, ml, 750, 28)).toBe(15_00);
    expect(costBasis(ml, 28)).toBe(1000);
    // 1.5 fl oz poured at $4.00 a fluid ounce is $6.00.
    expect(weighedPrice('44.355', 4_00, 'floz', 28)).toEqual({ cents: 6_00, exact: true });
    // 33 ml at 3 cents a millilitre is 99 cents.
    expect(weighedPrice('33', 3, 'ml', 28)).toEqual({ cents: 99, exact: true });
  });
});

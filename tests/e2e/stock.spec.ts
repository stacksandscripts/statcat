import { openFinancialForm, openRow } from './financial-actions';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { farFutureDate } from './dates';
import { changeShop, chooseShop } from './shop-choice';
import { FIRST_SHOP, SECOND_SHOP } from './global-setup';
import { MEMBER_EMAIL, OWNER_EMAIL } from './seed-users';
import { chooseSize, E2E_PRODUCT } from './product';
import { signIn } from './sign-in';

/**
 * Products and their stock (migrations 0034 and 0001), as staff and the
 * owner meet them.
 *
 * A sale picks a product; one that is missing is added in a dialog without
 * leaving the sale, and comes back selected. Stock is received on the Stock
 * page and sold from the day. Cost and profit are the owner's alone. Days are
 * borrowed from the daily-workflow block (dates.ts); every figure is invented.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

const nextDate = () => farFutureDate('daily-workflow');

/** A product of this test's own, added from the form's "not listed" link. */
async function addProductInline(page: Page, form: Locator, strain: string): Promise<void> {
  await form.getByRole('button', { name: 'Product not listed? Add a product' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a product', exact: true });
  // The test type, sold by weight in QP, HP and LB (global-setup.ts).
  await dialog
    .getByLabel('Product type')
    .selectOption({ label: `${E2E_PRODUCT.type} (by weight)` });
  await dialog.getByLabel('Brand').fill('Inline Supply');
  await dialog.getByLabel('Name', { exact: true }).fill(strain);
  await dialog.getByRole('button', { name: 'Add product' }).click();
  await expect(dialog).toHaveCount(0);
}

test('a missing product is added from the sale and comes back selected', async ({ page }) => {
  const date = nextDate();
  const strain = `Inline ${randomUUID().slice(0, 8)}`;
  await signIn(page, MEMBER_EMAIL);
  await page.goto(`/days/${date}`);

  await openFinancialForm(page, 'Add a product sale');
  const sale = page.getByRole('form', { name: 'Add a product sale' });
  // Typed before the product was found missing, and still there after.
  await sale.getByLabel('Unit price').fill('300.00');
  await addProductInline(page, sale, strain);

  const product = sale.getByLabel('Product', { exact: true });
  await expect(product.locator('option:checked')).toContainText(`Inline Supply · ${strain}`);
  await expect(sale.getByLabel('Unit price')).toHaveValue('300.00');

  // New, so nothing is in stock: the form says so, and the sale is refused.
  await chooseSize(sale, 'QP');
  await expect(sale.getByText('Only 0 g in stock')).toBeVisible();
  await sale.getByRole('button', { name: /^Record sale/ }).click();
  await expect(sale.getByRole('alert')).toContainText('not enough of that product in stock');
  await expect(page.getByRole('cell', { name: strain })).toHaveCount(0);
});

test('stock is received a pound at a time, and a sale takes it out', async ({ page }) => {
  const date = nextDate();
  const strain = `Stocked ${randomUUID().slice(0, 8)}`;
  await signIn(page, MEMBER_EMAIL);
  await page.goto('/stock');

  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  const receive = page.getByRole('form', { name: 'Receive stock' });
  await addProductInline(page, receive, strain);
  await receive.getByLabel('Date received').fill(date);
  await receive.getByRole('button', { name: '+ LB' }).click();
  await receive.getByRole('button', { name: '+ HP' }).click();
  await expect(receive.getByLabel('Grams received')).toHaveValue('672');
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toContainText(
    `Receipt of 672 g of Inline Supply · ${strain}`,
  );
  await expect(receive.getByLabel('Cost per pound')).toHaveCount(0);
  await page
    .getByRole('dialog', { name: 'Receive stock', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();

  const row = page
    .getByRole('table', { name: /stock on hand/ })
    .getByRole('row', { name: new RegExp(strain) });
  await expect(row).toContainText('672 g');

  // A member sees no cost, here or on the sale.
  await expect(page.getByRole('columnheader', { name: 'Cost', exact: true })).toHaveCount(0);

  await page.goto(`/days/${date}`);
  await openFinancialForm(page, 'Add a product sale');
  const sale = page.getByRole('form', { name: 'Add a product sale' });
  const product = sale.getByLabel('Product', { exact: true });
  const value = await product.locator('option', { hasText: strain }).first().getAttribute('value');
  await product.selectOption(value!);
  await expect(sale.getByText('672 g in stock')).toBeVisible();
  await chooseSize(sale, 'HP');
  await sale.getByLabel('Quantity').fill('2');
  await expect(sale.getByText('Uses 448 g (1 lb) · 224 g left after this sale')).toBeVisible();
  await expect(sale.getByText(/Profit/)).toHaveCount(0);
  await sale.getByLabel('Unit price').fill('500.00');
  await sale.getByRole('button', { name: /^Record sale/ }).click();
  await expect(page.getByRole('cell', { name: strain })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Profit' })).toHaveCount(0);

  await page.goto('/stock');
  await expect(
    page
      .getByRole('table', { name: /stock on hand/ })
      .getByRole('row', { name: new RegExp(strain) }),
  ).toContainText('224 g');
});

test('the owner sets a cost, and sees the profit on each sale', async ({ page }) => {
  const date = nextDate();
  const strain = `Costed ${randomUUID().slice(0, 8)}`;
  await signIn(page, OWNER_EMAIL);
  await page.goto('/stock');

  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  const receive = page.getByRole('form', { name: 'Receive stock' });
  await addProductInline(page, receive, strain);
  await receive.getByLabel('Date received').fill(date);
  await receive.getByRole('button', { name: '+ LB' }).click();
  // An invented cost: 800.00 a pound, so a quarter pound costs 200.00.
  await receive.getByLabel('Cost per pound').fill('800.00');
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toBeVisible();
  await page
    .getByRole('dialog', { name: 'Receive stock', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();

  const row = page
    .getByRole('table', { name: /stock on hand/ })
    .getByRole('row', { name: new RegExp(strain) });
  await expect(row).toContainText('$800.00');
  await expect(row.getByRole('textbox')).toHaveCount(0);
  await openRow(row);
  await row.getByRole('button', { name: 'Manage product', exact: true }).click();
  const productDialog = page.getByRole('dialog', {
    name: `Inline Supply · ${strain} (${E2E_PRODUCT.type})`,
    exact: true,
  });
  await expect(productDialog.getByLabel(/^Cost per pound of/)).toHaveValue('800.00');
  await productDialog.getByRole('button', { name: 'Close', exact: true }).click();

  await page.goto(`/days/${date}`);
  await openFinancialForm(page, 'Add a product sale');
  const sale = page.getByRole('form', { name: 'Add a product sale' });
  const product = sale.getByLabel('Product', { exact: true });
  const value = await product.locator('option', { hasText: strain }).first().getAttribute('value');
  await product.selectOption(value!);
  await chooseSize(sale, 'QP');
  await sale.getByLabel('Unit price').fill('350.00');
  await expect(sale.getByText('Cost $200.00')).toBeVisible();
  await expect(sale.getByText('Profit $150.00')).toBeVisible();
  await sale.getByRole('button', { name: /^Record sale/ }).click();

  const sold = page.getByRole('row', { name: new RegExp(strain) });
  await expect(sold).toContainText('$200.00');
  await expect(sold).toContainText('$150.00');
  await expect(page.getByLabel('Totals for the day')).toContainText('Bulk profit');
});

test('the shared stock ledger guides corrections to the shop that recorded the entry', async ({
  page,
}) => {
  const strain = `Cross-shop receipt ${randomUUID().slice(0, 8)}`;
  await signIn(page, OWNER_EMAIL);
  await page.goto('/stock');

  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  const receive = page.getByRole('form', { name: 'Receive stock' });
  await addProductInline(page, receive, strain);
  await receive.getByLabel('Date received').fill(nextDate());
  await receive.getByRole('button', { name: '+ LB' }).click();
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toContainText(strain);
  await changeShop(page, SECOND_SHOP, PASSWORD);
  await page.goto('/stock');

  const entry = page
    .getByRole('table', { name: /Stock received, moved and adjusted/ })
    .getByRole('row', { name: new RegExp(strain) });
  const correct = entry.getByRole('link', { name: 'Correct or void', exact: true });
  const switchShop = entry.getByRole('link', {
    name: `Switch to ${FIRST_SHOP} to correct`,
    exact: true,
  });
  // A phone shows the newest six entries until "Show all" is pressed, and the
  // other tests receive stock on later days while this one runs: its entry is
  // not always among those six.
  const showAll = page.getByText(/^Show all \d+ entries$/);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    if (await showAll.isVisible()) await showAll.click();
    await openRow(entry);
    await expect(correct).toHaveCount(0);
    await expect(switchShop).toBeVisible();
  }

  await switchShop.click();
  await expect(page).toHaveURL('/shop');
  await chooseShop(page, FIRST_SHOP);
  await page.getByLabel('Your password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Change shop', exact: true }).click();
  await expect(page).toHaveURL('/');
  await page.goto('/stock');

  // The page was reloaded, so the list is cut short again.
  if (await showAll.isVisible()) await showAll.click();
  await expect(entry).toBeVisible();
  await openRow(entry);
  await expect(switchShop).toHaveCount(0);
  await correct.click();
  await expect(
    page.getByRole('heading', { name: 'Correct or void the stock entry' }),
  ).toBeVisible();
});

test('the stock catalog is searchable and receiving and adjustments open on demand', async ({
  page,
}) => {
  const strain = `Catalog ${randomUUID().slice(0, 8)}`;
  await signIn(page, MEMBER_EMAIL);
  await page.goto('/stock');

  const receiveButton = page.getByRole('button', { name: 'Receive stock', exact: true });
  const adjustButton = page.getByRole('button', { name: 'Adjust count', exact: true });
  // On a phone, Adjust count is one of the choices behind the chevron, which
  // is also where the keyboard comes back to.
  const more = page.getByRole('button', { name: 'More to do with stock' });
  const openAdjust = async () => {
    if (await more.isVisible()) {
      await more.click();
      await page
        .getByRole('dialog', { name: 'Stock', exact: true })
        .getByRole('link', { name: /^Adjust count/ })
        .click();
      return more;
    }
    await adjustButton.click();
    return adjustButton;
  };
  const receive = page.getByRole('form', { name: 'Receive stock' });
  const adjust = page.getByRole('form', { name: 'Adjust stock' });
  const catalog = page.getByRole('region', { name: 'Product catalog' });
  await expect(receive).toBeHidden();
  await expect(adjust).toBeHidden();
  await expect(catalog).toBeVisible();

  await receiveButton.click();
  await addProductInline(page, receive, strain);
  await receive.getByLabel('Date received').fill(nextDate());
  await receive.getByRole('button', { name: '+ LB' }).click();
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toContainText('448 g');
  await page
    .getByRole('dialog', { name: 'Receive stock', exact: true })
    .getByRole('button', { name: 'Close' })
    .click();
  await expect(receiveButton).toBeFocused();

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: width === 390 ? 'dark' : 'light' });
    await page.goto('/stock');
    const search = catalog.getByRole('form', { name: 'Search stock catalog' });
    const count = page
      .getByRole('region', { name: 'Stock totals' })
      .locator('.stat')
      .filter({ has: page.getByText('Products', { exact: true }) })
      .locator('.stat-value');
    const totalBefore = await count.innerText();
    await search.getByRole('searchbox', { name: 'Find a product' }).fill(strain.toUpperCase());
    await search.getByRole('button', { name: 'Search', exact: true }).click();
    const rows = catalog.getByRole('table', { name: /stock on hand/ }).locator('tbody tr');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(strain);
    await expect(count).toHaveText(totalBefore);
    await expect(receive).toBeHidden();
    const opener = await openAdjust();
    await expect(adjust.getByLabel('Product', { exact: true })).toBeVisible();
    await page.getByRole('dialog', { name: 'Adjust a count', exact: true }).press('Escape');
    await expect(opener).toBeFocused();
    await catalog.getByRole('link', { name: 'Clear search' }).click();
    await expect(search.getByRole('searchbox')).toHaveValue('');
    await expect(rows.first()).toBeVisible();
  }

  await openAdjust();
  const productPicker = adjust.getByLabel('Product', { exact: true });
  const productOption = productPicker.locator('option', { hasText: strain });
  await productPicker.selectOption((await productOption.getAttribute('value'))!);
  await adjust.getByLabel('Date counted').fill(nextDate());
  await adjust.getByLabel('Change in grams').fill('-28');
  await adjust.getByLabel('Reason').selectOption('Recounted');
  await adjust.getByLabel('What happened').fill('Synthetic recount');
  await adjust.getByRole('button', { name: /^Save adjustment/ }).click();
  await expect(adjust.getByRole('status')).toContainText(strain);
  await page
    .getByRole('dialog', { name: 'Adjust a count', exact: true })
    .getByRole('button', { name: 'Close' })
    .click();
  const row = catalog.getByRole('row', { name: new RegExp(strain) });
  await expect(row).toContainText('420 g');

  const search = catalog.getByRole('form', { name: 'Search stock catalog' });
  await search.getByRole('searchbox').fill(strain);
  await search.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page).toHaveURL(/q=Catalog/);
  await expect(row.getByRole('button', { name: 'Retire', exact: true })).toHaveCount(0);
  await openRow(row);
  await row.getByRole('button', { name: 'Manage product', exact: true }).click();
  const manage = page.getByRole('dialog', {
    name: `Inline Supply · ${strain} (${E2E_PRODUCT.type})`,
    exact: true,
  });
  await expect(manage.getByLabel(/^Cost per pound of/)).toHaveCount(0);
  await manage.getByRole('button', { name: 'Retire', exact: true }).click();
  // Retiring asks first, naming the product; backing away changes nothing.
  const ask = page.getByRole('dialog', { name: /^Retire .+\?$/ });
  await expect(ask).toContainText(strain);
  await ask.getByRole('button', { name: 'Keep it on sale' }).click();
  await expect(manage.getByRole('button', { name: 'Retire', exact: true })).toBeVisible();
  await manage.getByRole('button', { name: 'Retire', exact: true }).click();
  await ask.getByRole('button', { name: /^Retire / }).click();
  await expect(catalog.getByText('No products match this search.')).toBeVisible();
  await catalog.getByRole('link', { name: 'Show retired', exact: true }).click();
  await expect(search.getByRole('searchbox')).toHaveValue(strain);
  await expect(row.getByText('Retired', { exact: true })).toBeVisible();
  await openRow(row);
  await row.getByRole('button', { name: 'Manage product', exact: true }).click();
  await manage.getByRole('button', { name: 'Reactivate', exact: true }).click();
  await expect(manage.getByRole('button', { name: 'Retire', exact: true })).toBeVisible();
});

test('a type sold by count is added, and its product is costed and sold each', async ({ page }) => {
  // The owner's example, with invented names: a candle that cost the shop 140.00
  // a unit, sold at a price entered with each sale.
  const date = nextDate();
  const run = randomUUID().slice(0, 8);
  const typeName = `Candle ${run}`;
  const name = `Banger ${run}`;
  await signIn(page, OWNER_EMAIL);
  await page.goto('/stock');

  const types = page.getByRole('region', { name: 'Product types' });
  await types.getByRole('button', { name: 'Add type', exact: true }).click();
  const addType = page.getByRole('dialog', { name: 'Add a product type' });
  await addType.getByLabel('Type name').fill(typeName);
  await addType.getByLabel('Sold').selectOption('count');
  await addType.getByRole('button', { name: 'Add type', exact: true }).click();
  await expect(addType.getByRole('status')).toContainText('Type added.');
  await addType.getByRole('button', { name: 'Close', exact: true }).click();
  const typeRow = types.getByRole('row', { name: new RegExp(typeName) });
  await expect(typeRow).toContainText('By count');
  await expect(typeRow).toContainText('Each');

  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  const receive = page.getByRole('form', { name: 'Receive stock' });
  await receive.getByRole('button', { name: 'Product not listed? Add a product' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a product', exact: true });
  await dialog.getByLabel('Product type').selectOption({ label: `${typeName} (by count)` });
  await dialog.getByLabel('Brand').fill('Killco');
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByLabel('Cost per unit').fill('140.00');
  await dialog.getByRole('button', { name: 'Add product' }).click();
  await expect(dialog).toHaveCount(0);
  await receive.getByLabel('Date received').fill(date);
  // Counted: no size buttons, and units rather than grams.
  await expect(receive.getByRole('button', { name: /^\+ / })).toHaveCount(0);
  await receive.getByLabel('Units received').fill('5');
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toContainText(
    `Receipt of 5 units of Killco · ${name} (${typeName})`,
  );
  await page
    .getByRole('dialog', { name: 'Receive stock', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  const row = page
    .getByRole('table', { name: /stock on hand/ })
    .getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText('5 units');
  await expect(row).toContainText('$140.00 per unit');

  await page.goto(`/days/${date}`);
  await openFinancialForm(page, 'Add a product sale');
  const sale = page.getByRole('form', { name: 'Add a product sale' });
  const product = sale.getByLabel('Product', { exact: true });
  const value = await product.locator('option', { hasText: name }).first().getAttribute('value');
  await product.selectOption(value!);
  // One size only, so there is nothing to choose.
  await expect(sale.getByRole('combobox', { name: 'Size', exact: true })).toHaveCount(0);
  await expect(sale.getByLabel('Sold as', { exact: true })).toHaveText('Each');
  await sale.getByLabel('Quantity').fill('2');
  await sale.getByLabel('Unit price').fill('200.00');
  await expect(sale.getByText('Uses 2 units · 3 units left after this sale')).toBeVisible();
  await expect(sale.getByText('Cost $280.00')).toBeVisible();
  await expect(sale.getByText('Profit $120.00')).toBeVisible();
  await sale.getByRole('button', { name: /^Record sale/ }).click();

  const sold = page.getByRole('row', { name: new RegExp(name) });
  await expect(sold).toContainText(typeName);
  await expect(sold).toContainText('Each');
  await expect(sold).toContainText('$400.00');
  await expect(sold).toContainText('$120.00');
});

test('a type sold by count gets a case of 12, received and sold a case at a time', async ({
  page,
}) => {
  // Invented: a wholesaler's boxed eggs, received and sold by the case.
  const date = nextDate();
  const run = randomUUID().slice(0, 8);
  const typeName = `Boxed eggs ${run}`;
  const name = `Large brown ${run}`;
  await signIn(page, OWNER_EMAIL);
  await page.goto('/stock');

  const types = page.getByRole('region', { name: 'Product types' });
  await types.getByRole('button', { name: 'Add type', exact: true }).click();
  const addType = page.getByRole('dialog', { name: 'Add a product type' });
  await addType.getByLabel('Type name').fill(typeName);
  await addType.getByLabel('Sold').selectOption('count');
  await addType.getByRole('button', { name: 'Add type', exact: true }).click();
  await expect(addType.getByRole('status')).toContainText('Type added.');
  await addType.getByRole('button', { name: 'Close', exact: true }).click();

  // A counted type has sizes too: "Each", and the packs added here.
  const typeRow = types.getByRole('row', { name: new RegExp(typeName) });
  await typeRow.getByRole('button', { name: 'Manage type', exact: true }).click();
  const manage = page.getByRole('dialog', { name: typeName, exact: true });
  const sizes = manage.getByRole('region', { name: `Sizes of ${typeName}` });
  await expect(sizes.getByText('Each', { exact: true })).toBeVisible();
  const addSize = sizes.getByRole('form', { name: `Add a size to ${typeName}` });
  await addSize.getByLabel(`New size of ${typeName}`, { exact: true }).fill('Case');
  await addSize.getByLabel(`Units in the new size of ${typeName}`).fill('2.5');
  await addSize.getByRole('button', { name: 'Add size', exact: true }).click();
  await expect(addSize.getByRole('alert')).toContainText('whole number');
  // A refused form starts over, as every form here does after a save.
  await addSize.getByLabel(`New size of ${typeName}`, { exact: true }).fill('Case');
  await addSize.getByLabel(`Units in the new size of ${typeName}`).fill('12');
  await addSize.getByRole('button', { name: 'Add size', exact: true }).click();
  await expect(sizes.getByText('Case (12 units)', { exact: true })).toBeVisible();
  await manage.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(typeRow).toContainText('Each, Case (12 units)');

  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  const receive = page.getByRole('form', { name: 'Receive stock' });
  await receive.getByRole('button', { name: 'Product not listed? Add a product' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a product', exact: true });
  await dialog.getByLabel('Product type').selectOption({ label: `${typeName} (by count)` });
  await dialog.getByLabel('Brand').fill('Hillside Farm');
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByLabel('Cost per unit').fill('0.25');
  await dialog.getByRole('button', { name: 'Add product' }).click();
  await expect(dialog).toHaveCount(0);
  await receive.getByLabel('Date received').fill(date);
  // A case at a time; no button for "Each", which is typed.
  const quick = receive.getByRole('group', { name: 'Add a size' });
  await expect(quick.getByRole('button')).toHaveCount(1);
  await quick.getByRole('button', { name: '+ Case', exact: true }).click();
  await quick.getByRole('button', { name: '+ Case', exact: true }).click();
  await quick.getByRole('button', { name: '+ Case', exact: true }).click();
  await expect(receive.getByLabel('Units received')).toHaveValue('36');
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toContainText(
    `Receipt of 36 units of Hillside Farm · ${name} (${typeName})`,
  );
  await page
    .getByRole('dialog', { name: 'Receive stock', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();

  await page.goto(`/days/${date}`);
  await openFinancialForm(page, 'Add a product sale');
  const sale = page.getByRole('form', { name: 'Add a product sale' });
  const product = sale.getByLabel('Product', { exact: true });
  const value = await product.locator('option', { hasText: name }).first().getAttribute('value');
  await product.selectOption(value!);
  await chooseSize(sale, 'Case');
  await sale.getByLabel('Quantity').fill('2');
  await sale.getByLabel('Unit price').fill('5.00');
  await expect(sale.getByText('Uses 24 units · 12 units left after this sale')).toBeVisible();
  await expect(sale.getByText('Cost $6.00')).toBeVisible();
  await sale.getByRole('button', { name: /^Record sale/ }).click();

  const sold = page.getByRole('row', { name: new RegExp(name) });
  await expect(sold).toContainText('Case · 12 units');
  await expect(sold).toContainText('$10.00');
});

test('a type sold by the kilogram is received, shown and costed in kilograms', async ({ page }) => {
  // Invented: a poultry wholesaler's whole birds, bought at 3.20 a kilogram.
  const date = nextDate();
  const run = randomUUID().slice(0, 8);
  const typeName = `Whole birds ${run}`;
  const name = `Free range ${run}`;
  await signIn(page, OWNER_EMAIL);
  await page.goto('/stock');

  const types = page.getByRole('region', { name: 'Product types' });
  await types.getByRole('button', { name: 'Add type', exact: true }).click();
  const addType = page.getByRole('dialog', { name: 'Add a product type' });
  await addType.getByLabel('Type name').fill(typeName);
  await addType.getByLabel('Sold').selectOption('weight');
  await addType.getByLabel('Amounts in').selectOption('kg');
  await addType.getByLabel('Cost per').selectOption('kg');
  await addType.getByRole('button', { name: 'Add type', exact: true }).click();
  await expect(addType.getByRole('status')).toContainText('Type added.');
  await addType.getByRole('button', { name: 'Close', exact: true }).click();

  const typeRow = types.getByRole('row', { name: new RegExp(typeName) });
  await expect(typeRow).toContainText('By weight · kg, cost per kg');
  await typeRow.getByRole('button', { name: 'Manage type', exact: true }).click();
  const manage = page.getByRole('dialog', { name: typeName, exact: true });
  const addSize = manage.getByRole('form', { name: `Add a size to ${typeName}` });
  await addSize.getByLabel(`New size of ${typeName}`, { exact: true }).fill('Case');
  await addSize.getByLabel(`Kilograms in the new size of ${typeName}`).fill('10');
  await addSize.getByRole('button', { name: 'Add size', exact: true }).click();
  await expect(manage.getByText('Case (10 kg)', { exact: true })).toBeVisible();
  await manage.getByRole('button', { name: 'Close', exact: true }).click();

  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  const receive = page.getByRole('form', { name: 'Receive stock' });
  await receive.getByRole('button', { name: 'Product not listed? Add a product' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a product', exact: true });
  await dialog.getByLabel('Product type').selectOption({ label: `${typeName} (by weight, kg)` });
  await dialog.getByLabel('Brand').fill('Valley Farm');
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByLabel('Cost per kilogram').fill('3.20');
  await dialog.getByRole('button', { name: 'Add product' }).click();
  await expect(dialog).toHaveCount(0);
  await receive.getByLabel('Date received').fill(date);
  // Too fine for a kilogram is refused, not rounded.
  await receive.getByLabel('Kilograms received').fill('2500.0005');
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByText(/at most three decimals/)).toBeVisible();
  await receive.getByLabel('Kilograms received').fill('2500.5');
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toContainText(
    `Receipt of 2500.5 kg of Valley Farm · ${name} (${typeName})`,
  );
  await page
    .getByRole('dialog', { name: 'Receive stock', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  const row = page
    .getByRole('table', { name: /stock on hand/ })
    .getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText('2,500.5 kg');
  await expect(row).toContainText('$3.20 per kilogram');

  await page.goto(`/days/${date}`);
  await openFinancialForm(page, 'Add a product sale');
  const sale = page.getByRole('form', { name: 'Add a product sale' });
  const product = sale.getByLabel('Product', { exact: true });
  const value = await product.locator('option', { hasText: name }).first().getAttribute('value');
  await product.selectOption(value!);
  // Its size is shown in kilograms, beside selling by the weight on the scale.
  await sale.getByLabel('Sold as', { exact: true }).selectOption({ label: 'Case (10 kg)' });
  await sale.getByLabel('Quantity').fill('3');
  await sale.getByLabel('Unit price').fill('45.00');
  await expect(sale.getByText('Uses 30 kg · 2,470.5 kg left after this sale')).toBeVisible();
  await expect(sale.getByText('Cost $96.00')).toBeVisible();
  await sale.getByRole('button', { name: /^Record sale/ }).click();

  const sold = page.getByRole('row', { name: new RegExp(name) });
  await expect(sold).toContainText('Case · 10 kg');
  await expect(sold).toContainText('$135.00');
});

test('a bird is sold by its weight on the scale, rounded half up to the cent', async ({ page }) => {
  // Invented: whole turkeys sold by the kilogram, with no fixed sizes at all.
  const date = nextDate();
  const run = randomUUID().slice(0, 8);
  const typeName = `Turkeys ${run}`;
  const name = `Bronze ${run}`;
  await signIn(page, OWNER_EMAIL);
  await page.goto('/stock');

  const types = page.getByRole('region', { name: 'Product types' });
  await types.getByRole('button', { name: 'Add type', exact: true }).click();
  const addType = page.getByRole('dialog', { name: 'Add a product type' });
  await addType.getByLabel('Type name').fill(typeName);
  await addType.getByLabel('Sold').selectOption('weight');
  await addType.getByLabel('Amounts in').selectOption('kg');
  await addType.getByLabel('Cost per').selectOption('kg');
  await addType.getByRole('button', { name: 'Add type', exact: true }).click();
  await expect(addType.getByRole('status')).toContainText('Type added.');
  await addType.getByRole('button', { name: 'Close', exact: true }).click();

  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  const receive = page.getByRole('form', { name: 'Receive stock' });
  await receive.getByRole('button', { name: 'Product not listed? Add a product' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a product', exact: true });
  await dialog.getByLabel('Product type').selectOption({ label: `${typeName} (by weight, kg)` });
  await dialog.getByLabel('Brand').fill('Valley Farm');
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByLabel('Cost per kilogram').fill('3.20');
  await dialog.getByRole('button', { name: 'Add product' }).click();
  await expect(dialog).toHaveCount(0);
  await receive.getByLabel('Date received').fill(date);
  await receive.getByLabel('Kilograms received').fill('50');
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toContainText('Receipt of 50 kg');

  await page.goto(`/days/${date}`);
  await openFinancialForm(page, 'Add a product sale');
  const sale = page.getByRole('form', { name: 'Add a product sale' });
  const product = sale.getByLabel('Product', { exact: true });
  const value = await product.locator('option', { hasText: name }).first().getAttribute('value');
  await product.selectOption(value!);
  // No sizes, so selling by weight is the only way, and needs no choice.
  await expect(sale.getByLabel('Sold as', { exact: true })).toHaveText('By weight');
  await sale.getByLabel('Weight (kg)').fill('1.37');
  await sale.getByLabel('Price per kg').fill('8.99');
  // 1.37 kg at 8.99 is 12.3163: the total is shown, rounded, before saving.
  await expect(sale.getByText(/Comes to \$12\.32/)).toBeVisible();
  await expect(sale.getByText('rounded to the cent')).toBeVisible();
  await expect(sale.getByText('Uses 1.37 kg · 48.63 kg left after this sale')).toBeVisible();
  await expect(sale.getByText('Cost $4.38')).toBeVisible();
  await sale.getByRole('button', { name: /^Record sale/ }).click();
  await expect(sale.getByRole('status')).toContainText(
    `Sale of 1.37 kg of Valley Farm · ${name} (${typeName}) at $8.99 per kg`,
  );
  await page
    .getByRole('dialog', { name: 'Add a product sale', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();

  const sold = page.getByRole('row', { name: new RegExp(name) });
  await expect(sold).toContainText('By weight · 1.37 kg');
  await expect(sold).toContainText('$8.99 per kg');
  await expect(sold).toContainText('$12.32');

  // Weighed again: 1.5 kg at 8.99 is 13.485, so 13.49.
  await sold.getByRole('link', { name: 'Correct or void' }).click();
  await page.getByRole('link', { name: 'Correct the figures' }).click();
  const form = page.getByRole('form', { name: 'Correct this entry' });
  await expect(form.getByLabel('Weight (kg)')).toHaveValue('1.37');
  await expect(form.getByLabel('Price per kg')).toHaveValue('8.99');
  await form.getByLabel('Weight (kg)').fill('1.5');
  await form.getByLabel('Reason for the correction').fill('Weighed again');
  await page.getByRole('button', { name: 'Review correction' }).click();
  await page.getByRole('button', { name: /^Confirm correction at / }).click();
  await expect(page).toHaveURL(new RegExp(`/days/${date}`));
  const corrected = page.getByRole('row', { name: new RegExp(name) });
  await expect(corrected).toContainText('By weight · 1.5 kg');
  await expect(corrected).toContainText('$13.49');
});

test('a saved selling price starts the sale, and a discount comes off the line', async ({
  page,
}) => {
  const date = nextDate();
  const strain = `Priced ${randomUUID().slice(0, 8)}`;
  await signIn(page, OWNER_EMAIL);
  await page.goto('/stock');

  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  const receive = page.getByRole('form', { name: 'Receive stock' });
  await addProductInline(page, receive, strain);
  await receive.getByLabel('Date received').fill(date);
  await receive.getByRole('button', { name: '+ LB' }).click();
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toBeVisible();
  await page
    .getByRole('dialog', { name: 'Receive stock', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();

  const row = page
    .getByRole('table', { name: /stock on hand/ })
    .getByRole('row', { name: new RegExp(strain) });
  await openRow(row);
  await row.getByRole('button', { name: 'Manage product', exact: true }).click();
  const prices = page.getByRole('form', {
    name: `Selling prices of Inline Supply · ${strain}`,
    exact: false,
  });
  // An invented price: 25.00 for a QP.
  await prices.getByLabel(/^Price of .*, QP$/).fill('25.00');
  await prices.getByRole('button', { name: 'Save prices' }).click();
  await expect(prices.getByRole('status')).toContainText('Prices saved');

  await page.goto(`/days/${date}`);
  await openFinancialForm(page, 'Add a product sale');
  const sale = page.getByRole('form', { name: 'Add a product sale' });
  const product = sale.getByLabel('Product', { exact: true });
  const value = await product.locator('option', { hasText: strain }).first().getAttribute('value');
  await product.selectOption(value!);
  await chooseSize(sale, 'QP');
  await expect(sale.getByLabel('Unit price')).toHaveValue('25.00');
  // No saved price for an HP: the price empties, and comes back with the QP.
  await chooseSize(sale, 'HP');
  await expect(sale.getByLabel('Unit price')).toHaveValue('');
  await chooseSize(sale, 'QP');
  await expect(sale.getByLabel('Unit price')).toHaveValue('25.00');

  await sale.getByLabel('Quantity').fill('3');
  await sale.getByLabel('Discount').fill('10%');
  await expect(sale.getByText('$7.50 off · line comes to $67.50')).toBeVisible();
  await sale.getByLabel('Discount').fill('80.00');
  await expect(sale.getByText('A discount cannot be more than the line comes to.')).toBeVisible();
  await sale.getByLabel('Discount').fill('10%');
  await sale.getByRole('button', { name: /^Record sale/ }).click();

  const recorded = page.getByRole('row', { name: new RegExp(strain) });
  await expect(recorded).toContainText('$67.50');
  await expect(recorded).toContainText('less 10% ($7.50)');
});

test('goods brought back are refunded at their share of the line, and go back on the shelf', async ({
  page,
}) => {
  const date = nextDate();
  const strain = `Returned ${randomUUID().slice(0, 8)}`;
  await signIn(page, OWNER_EMAIL);
  await page.goto('/stock');

  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  const receive = page.getByRole('form', { name: 'Receive stock' });
  await addProductInline(page, receive, strain);
  await receive.getByLabel('Date received').fill(date);
  await receive.getByRole('button', { name: '+ LB' }).click();
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toBeVisible();

  await page.goto(`/days/${date}`);
  await openFinancialForm(page, 'Add a product sale');
  const sale = page.getByRole('form', { name: 'Add a product sale' });
  const product = sale.getByLabel('Product', { exact: true });
  const value = await product.locator('option', { hasText: strain }).first().getAttribute('value');
  await product.selectOption(value!);
  await chooseSize(sale, 'QP');
  // Invented: 3 × $10.00 less $0.01 is $29.99.
  await sale.getByLabel('Quantity').fill('3');
  await sale.getByLabel('Unit price').fill('10.00');
  await sale.getByLabel('Discount').fill('0.01');
  await sale.getByRole('button', { name: /^Record sale/ }).click();
  const recorded = page
    .getByRole('table', { name: /Product sales recorded/ })
    .getByRole('row', { name: new RegExp(strain) });
  await expect(recorded).toContainText('$29.99');
  await page
    .getByRole('dialog', { name: 'Add a product sale', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();

  await recorded.getByRole('button', { name: 'Return', exact: true }).click();
  const back = page.getByRole('form', { name: new RegExp(`^Return .*${strain}`) });
  await expect(back.getByLabel('Came back on')).toHaveValue(date);
  await back.getByLabel('How many').fill('2');
  // A third of $29.99 rounds to $10.00; two thirds to $19.99.
  await expect(back.getByText('Refund $19.99.')).toBeVisible();
  await back.getByLabel('How many').fill('4');
  await back.getByLabel('How many').fill('1');
  await expect(back.getByText('Refund $10.00.')).toBeVisible();
  await back.getByLabel('Why it came back').fill('Invented: bag split');
  await back.getByRole('button', { name: /^Record return/ }).click();
  await expect(back.getByRole('status')).toBeVisible();

  await page.reload();
  const returns = page.getByRole('table', { name: /Goods brought back/ });
  await expect(returns.getByRole('row', { name: new RegExp(strain) })).toContainText(
    '$10.00 · paid back, restocked',
  );
  await page.getByText('Revenue breakdown').click();
  await expect(page.getByText('After $10.00 paid back for returns')).toBeVisible();
  // Two are left to come back.
  await page
    .getByRole('table', { name: /Product sales recorded/ })
    .getByRole('row', { name: new RegExp(strain) })
    .getByRole('button', { name: 'Return', exact: true })
    .click();
  await expect(
    page.getByRole('form', { name: new RegExp(`^Return .*${strain}`) }).getByText('Up to 2 of 3'),
  ).toBeVisible();
});

test('a stocktake counts the shelf, shows each difference, and brings the books to it', async ({
  page,
}) => {
  const strain = `Counted ${randomUUID().slice(0, 8)}`;
  await signIn(page, OWNER_EMAIL);
  await page.goto('/stock');
  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  const receive = page.getByRole('form', { name: 'Receive stock' });
  await addProductInline(page, receive, strain);
  const received = nextDate();
  await receive.getByLabel('Date received').fill(received);
  await receive.getByRole('button', { name: '+ LB' }).click();
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toBeVisible();

  await page.goto('/stock/count');
  const form = page.getByRole('form', { name: 'Count stock' });
  await form.getByLabel('Find a product').fill(strain);
  const row = form.getByRole('row', { name: new RegExp(strain) });
  // The books are shown as they stood at the end of the day counted, as the
  // count is saved against them: today, the stock received later is not yet
  // there.
  await expect(row.locator('td').first()).toHaveText('0 g');
  await form.getByLabel('Counted on').fill(received);
  await expect(page).toHaveURL(new RegExp(`on=${received}`));
  await expect(row).toContainText('448 g');
  await row.getByLabel(new RegExp(`^Counted of .*${strain}`)).fill('420');
  await expect(row).toContainText('-28 g');
  // Kept in this browser until it is saved.
  await page.reload();
  await form.getByLabel('Find a product').fill(strain);
  await expect(row.getByLabel(new RegExp(`^Counted of .*${strain}`))).toHaveValue('420');
  await form.getByLabel('Only what differs').check();
  await expect(form.getByRole('row', { name: new RegExp(strain) })).toBeVisible();
  await form.getByRole('button', { name: /^Save count/ }).click();

  await expect(page.getByRole('status')).toContainText('Count saved');
  const counted = page.getByRole('row', { name: new RegExp(strain) });
  await expect(counted).toContainText('448 g');
  await expect(counted).toContainText('420 g');
  await expect(counted).toContainText('-28 g');

  await page.goto('/stock');
  await expect(
    page
      .getByRole('table', { name: /stock on hand/ })
      .getByRole('row', { name: new RegExp(strain) }),
  ).toContainText('420 g');
});

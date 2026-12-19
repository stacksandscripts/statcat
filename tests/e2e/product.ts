import type { Locator } from '@playwright/test';

/**
 * The product the specs sell when they record a sale for some other reason.
 * Every new bulk or credit sale names a product with stock, in a size of its
 * type (migrations 0034 and 0001); global-setup.ts adds this one, of a type
 * sold by weight in QP, HP and LB, with far more stock than a run sells.
 */
export const E2E_PRODUCT = {
  brand: 'E2E Supply',
  variety: 'E2E Strain',
  type: 'E2E Coffee',
} as const;

/** "E2E Supply · E2E Strain (E2E Coffee)", as the forms name it. */
export const E2E_PRODUCT_LABEL =
  `${E2E_PRODUCT.brand} · ${E2E_PRODUCT.variety} (${E2E_PRODUCT.type})` as const;

/** Chooses the test product on a sale form. */
export async function chooseProduct(form: Locator): Promise<void> {
  const select = form.getByLabel('Product', { exact: true });
  const value = await select
    .locator('option', { hasText: E2E_PRODUCT_LABEL })
    .first()
    .getAttribute('value');
  await select.selectOption(value!);
}

/** Chooses a size on a sale form by its label: "QP", "HP" or "LB". */
export async function chooseSize(form: Locator, label: string): Promise<void> {
  const select = form.getByLabel('Sold as', { exact: true });
  const value = await select
    .locator('option', { hasText: new RegExp(`^${label} \\(`) })
    .first()
    .getAttribute('value');
  await select.selectOption(value!);
}

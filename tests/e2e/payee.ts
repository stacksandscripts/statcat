import type { Locator } from '@playwright/test';

/**
 * The payee the specs choose when they record an expense for some other
 * reason. Every expense other than salary names who it was paid to (migration
 * 0033); global-setup.ts adds this one, paid under every category but salary.
 */
export const E2E_PAYEE = 'E2E Payee';

/**
 * The payee of the repeating bills spec alone (migration 0033). Its bills
 * fall on real days, so global-setup.ts sweeps everything from its schedules,
 * and no other spec's supplier totals see them.
 */
export const E2E_LANDLORD = 'E2E Landlord';

/** Chooses the test payee on an expense form, once its category is chosen. */
export async function choosePayee(form: Locator): Promise<void> {
  await form.getByLabel('Paid to').selectOption({ label: E2E_PAYEE });
}

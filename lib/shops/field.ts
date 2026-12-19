import type { Shop } from './shops';

/** The form field that says which shop a form was opened for. */
export const SHOP_FIELD = 'shopId';

/**
 * Why a form must not be saved into the current shop, or null if it may.
 *
 * The shop is chosen per session, not per tab. Change shop in one tab and
 * a form left open in another tab still shows the old shop, while its save
 * would land in the new one. So every form says which shop it was opened for,
 * and a save into any other shop is refused, with nothing written. A form
 * that does not say is refused too, so a form added without the field fails
 * the first time it is used rather than writing to whichever shop is current.
 */
export function shopMismatch(
  submitted: FormDataEntryValue | null,
  current: Shop,
  shops: readonly Shop[],
  /**
   * The shops the account works in (migration 0018). A form for a shop of the
   * business outside these was opened before the owner took it away, or was
   * altered: it is refused as such, not as a change of shop nobody made.
   */
  worksIn: readonly Shop[] = shops,
): string | null {
  if (typeof submitted !== 'string' || submitted === '') {
    return 'This form did not say which shop it was for, so nothing was saved. Reload the page and try again.';
  }
  if (Number(submitted) === current.id) return null;
  const opened = shops.find((shop) => shop.id === Number(submitted));
  if (opened && !worksIn.some((shop) => shop.id === opened.id)) {
    return `You are not set up to work at ${opened.name}, so nothing was saved. Reload the page to work in ${current.name}.`;
  }
  return opened
    ? `This page was opened for ${opened.name}, but you have since changed to ${current.name}. Nothing was saved. Reload the page to work in ${current.name}.`
    : 'This form was for a shop that no longer exists, so nothing was saved. Reload the page.';
}

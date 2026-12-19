/**
 * Expense-category options for a correction form.
 *
 * The option list comes from `listExpenseCategories`, which filters on
 * `is_active`. A category retired after an expense was booked therefore falls
 * out of the list, and a select whose options omit its bound value silently
 * falls back to the first option — so correcting an old expense's amount would
 * also, invisibly, re-file it under a different category. Keeping the row's own
 * category in the list makes the correction say what it does.
 */
export function categoryOptionsFor(
  categories: readonly { id: number; name: string }[],
  currentId: number,
  currentName: string,
): readonly { id: number; name: string }[] {
  if (categories.some((category) => category.id === currentId)) return categories;
  return [...categories, { id: currentId, name: `${currentName} (retired)` }];
}

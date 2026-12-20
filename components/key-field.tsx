/**
 * The key that makes a save happen once, however many times the form is sent:
 * generated when the form opens (useEntryForm) and stored with the entry, so a
 * double tap or a retry over a poor connection finds the first entry instead
 * of adding a second. Hidden, and the one place the field's name is written;
 * the forms each wrote it out for themselves.
 */
export function KeyField({ value }: { value: string }) {
  return <input type="hidden" name="idempotencyKey" value={value} />;
}

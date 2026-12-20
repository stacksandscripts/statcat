import type { z } from 'zod';

/**
 * A form's refused fields, keyed by field name, first message per field: what
 * every server action returns when its input does not parse. Kept in one place
 * because thirteen hand copies of it were how the save-error handling around
 * it drifted apart.
 */
export function fieldErrorsFrom(error: z.ZodError): { fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || 'form';
    fieldErrors[key] ??= issue.message;
  }
  return { fieldErrors };
}

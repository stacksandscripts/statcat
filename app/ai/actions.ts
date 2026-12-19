'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { assertSameOrigin, authorize } from '@/lib/auth/current';
import { ClaudeKeyError, makeClaudeKey, revokeClaudeKey } from '@/lib/claude/keys';
import { withActor } from '@/lib/db/tx';

/**
 * Making and revoking AI access keys (claude_keys). The owner's alone (claude:manage); the
 * database refuses anyone else (SC076) and any change to a key but its
 * revoking (SC077).
 */

export interface ClaudeFormState {
  readonly error?: string;
  readonly notice?: string;
  readonly fieldErrors?: Record<string, string>;
  /** The key just made. Shown once, here, and never stored in the clear. */
  readonly made?: { readonly label: string; readonly token: string; readonly expiresAt: string };
}

const OWNER_ONLY = 'Only the owner can make or revoke AI access keys.';

/** A refusal said as a sentence. The database's own codes come back from COMMIT too. */
function explained(error: unknown): ClaudeFormState {
  if (error instanceof ClaudeKeyError) return { error: error.message };
  const code = (error as { code?: string }).code;
  if (code === 'SC076' || code === 'SC077') return { error: (error as Error).message };
  throw error;
}

function done(): void {
  revalidatePath('/ai');
}

/** The shops ticked, or every shop; null when nothing was chosen. */
function shopsFrom(formData: FormData): 'all' | number[] | null {
  if (formData.get('allShops') === 'on') return 'all';
  const ids = formData
    .getAll('shops')
    .filter(
      (value): value is string => typeof value === 'string' && /^[1-9][0-9]{0,9}$/.test(value),
    )
    .map(Number);
  return ids.length > 0 ? ids : null;
}

export async function makeClaudeKeyAction(
  _prev: ClaudeFormState,
  formData: FormData,
): Promise<ClaudeFormState> {
  await assertSameOrigin();
  const auth = await authorize('claude:manage');
  if (!auth.ok) return { error: OWNER_ONLY };

  const fieldErrors: Record<string, string> = {};
  const label = formData.get('label');
  if (typeof label !== 'string' || label.trim() === '') {
    fieldErrors.label = 'Name the key after the computer or person who will use it.';
  }
  const shops = shopsFrom(formData);
  if (shops === null) fieldErrors.shops = 'Choose the shops the key can read, or every shop.';
  const scopes = formData.getAll('scopes').filter((value) => typeof value === 'string');
  if (scopes.length === 0) fieldErrors.scopes = 'Choose at least one thing it may read.';
  if (Object.keys(fieldErrors).length > 0) return { fieldErrors };

  let made;
  try {
    made = await withActor(auth.principal, (client) =>
      makeClaudeKey(client, {
        madeBy: auth.principal.id,
        label: label as string,
        scopes,
        shops: shops!,
        days: String(formData.get('days') ?? ''),
      }),
    );
  } catch (error) {
    return explained(error);
  }
  done();
  return {
    made: {
      label: (label as string).trim().replace(/\s+/g, ' '),
      token: made.token,
      expiresAt: made.expiresAt.toISOString(),
    },
  };
}

const revokeForm = z.object({
  id: z.coerce.number().int().positive(),
  version: z.coerce.number().int().positive(),
  reason: z.string(),
});

export async function revokeClaudeKeyAction(
  _prev: ClaudeFormState,
  formData: FormData,
): Promise<ClaudeFormState> {
  await assertSameOrigin();
  const auth = await authorize('claude:manage');
  if (!auth.ok) return { error: OWNER_ONLY };
  const parsed = revokeForm.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    reason: formData.get('reason') ?? '',
  });
  if (!parsed.success)
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  try {
    await withActor(auth.principal, (client) =>
      revokeClaudeKey(client, {
        id: parsed.data.id,
        revokedBy: auth.principal.id,
        reason: parsed.data.reason,
        version: parsed.data.version,
      }),
    );
  } catch (error) {
    return explained(error);
  }
  done();
  return { notice: 'Revoked. The next call with that key is refused.' };
}

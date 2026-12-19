'use server';

import { countOf } from '@/lib/count';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { assertSameOrigin, authorize, requestMeta } from '@/lib/auth/current';
import {
  createAccount,
  revokeSession,
  setAccountShops,
  setUserRole,
  setUserStatus,
} from '@/lib/auth/administration';
import type { ShopAccess } from '@/lib/shops/access';
import { issueSetupToken } from '@/lib/auth/service';
import { INVITE_TTL_MS, RESET_TTL_MS, setupPath } from '@/lib/auth/setup-token';
import {
  AccountNotFoundError,
  DuplicateEmailError,
  LastOwnerError,
  NotPermittedError,
  ShopAccessRefusedError,
} from '@/lib/auth/errors';
import { refusal } from '@/lib/auth/refusals';

/**
 * Server actions for account administration.
 *
 * Each authorizes for itself rather than trusting the page that rendered the
 * form, and each capability is the narrow one: inviting and promoting ask for
 * `users:manage`, which only the owner holds, while suspending asks for
 * `users:suspend`, which an administrator holds too. Revoking access is the
 * urgent case and should not wait for one person.
 *
 * These checks are the polite half. They stop the interface offering work that
 * would fail. The database is the half that holds when the application is
 * mistaken: migration 0015 withheld the privilege outright, and the functions
 * added in 0016 re-check the acting role for themselves. It is not a defence
 * against a compromised runtime role, which sets that acting role itself; see
 * ops/SECURITY.md.
 */

export interface UserFormState {
  readonly error?: string;
  readonly fieldErrors?: Record<string, string>;
  /** A one-time link, shown once because only its hash is stored. */
  readonly link?: string;
  readonly linkFor?: string;
  readonly notice?: string;
}

const inviteInput = z.object({
  email: z
    .string({ error: 'Enter an email address.' })
    .trim()
    .min(3, 'Enter a valid email address.')
    .max(320, 'Email addresses must be 320 characters or fewer.')
    .email('Enter a valid email address.'),
  role: z.enum(['member', 'admin', 'owner'], { error: 'Choose a role.' }),
  displayName: z.string().trim().max(120, 'Names must be 120 characters or fewer.').optional(),
});

const roleInput = z.object({
  userId: z.string().uuid(),
  role: z.enum(['member', 'admin', 'owner']),
});

const statusInput = z.object({
  userId: z.string().uuid(),
  status: z.enum(['active', 'inactive']),
});

const userIdInput = z.object({ userId: z.string().uuid() });

/** Said when someone other than an owner is left with no shop at all. */
const CHOOSE_A_SHOP = 'Choose the shops they work at, or every shop.';

/**
 * The shops chosen on a form: "every shop", or the shops ticked one by one
 * (migration 0018). Null when nothing was chosen, which only an owner may be.
 */
function shopChoiceFrom(formData: FormData): ShopAccess | null {
  if (formData.get('allShops') === 'on') return { allShops: true, shopIds: [] };
  const shopIds = formData
    .getAll('shops')
    .filter(
      (value): value is string => typeof value === 'string' && /^[1-9][0-9]{0,9}$/.test(value),
    )
    .map(Number);
  return shopIds.length > 0 ? { allShops: false, shopIds } : null;
}

const sessionInput = z.object({
  userId: z.string().uuid(),
  sessionId: z.coerce.number().int().positive(),
});

function fieldErrorsFrom(error: z.ZodError): UserFormState {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || 'form';
    fieldErrors[key] ??= issue.message;
  }
  return { fieldErrors };
}

/**
 * Turns a refusal into something a person can act on.
 *
 * NotPermittedError carries the database's own wording, because "only the owner
 * may create an account" and "an administrator may not suspend an owner" are
 * different refusals and the difference is actionable.
 */
function explain(error: unknown): UserFormState {
  if (error instanceof DuplicateEmailError) {
    return { error: `${error.message} Look for it in the list; it may be suspended.` };
  }
  if (error instanceof LastOwnerError) {
    return { error: error.message };
  }
  if (error instanceof AccountNotFoundError) {
    return { error: `${error.message} Reload the page.` };
  }
  if (error instanceof NotPermittedError || error instanceof ShopAccessRefusedError) {
    return { error: error.message };
  }
  throw error;
}

function refresh(): void {
  revalidatePath('/users');
}

export async function inviteAction(
  _prev: UserFormState,
  formData: FormData,
): Promise<UserFormState> {
  await assertSameOrigin();
  const auth = await authorize('users:manage');
  if (!auth.ok) return { error: 'Only the owner can add an account.' };

  const parsed = inviteInput.safeParse({
    email: formData.get('email'),
    role: formData.get('role'),
    displayName: formData.get('displayName') || undefined,
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  // An owner works in every shop; anyone else is given theirs here.
  const shops = shopChoiceFrom(formData);
  if (!shops && parsed.data.role !== 'owner') return { fieldErrors: { shops: CHOOSE_A_SHOP } };

  try {
    const created = await createAccount(
      auth.principal,
      {
        email: parsed.data.email,
        role: parsed.data.role,
        displayName: parsed.data.displayName ?? null,
        shops: shops ?? { allShops: true, shopIds: [] },
      },
      INVITE_TTL_MS,
      await requestMeta(),
    );
    refresh();
    return { link: setupPath(created.token), linkFor: parsed.data.email };
  } catch (error) {
    return explain(error);
  }
}

/** Re-issues a link for an account that already exists. Invalidates the old one. */
export async function resetLinkAction(
  _prev: UserFormState,
  formData: FormData,
): Promise<UserFormState> {
  await assertSameOrigin();
  const auth = await authorize('users:manage');
  if (!auth.ok) return { error: 'Only the owner can issue a link.' };

  const parsed = userIdInput.safeParse({ userId: formData.get('userId') });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    const issued = await issueSetupToken(parsed.data.userId, RESET_TTL_MS, await requestMeta());
    refresh();
    return {
      link: setupPath(issued.token),
      linkFor: String(formData.get('email') ?? 'that account'),
    };
  } catch (error) {
    return explain(error);
  }
}

export async function roleAction(_prev: UserFormState, formData: FormData): Promise<UserFormState> {
  await assertSameOrigin();
  const auth = await authorize('users:manage');
  if (!auth.ok) return { error: 'Only the owner can change a role.' };

  const parsed = roleInput.safeParse({
    userId: formData.get('userId'),
    role: formData.get('role'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await setUserRole(auth.principal, parsed.data.userId, parsed.data.role);
    refresh();
    return { notice: 'Role changed.' };
  } catch (error) {
    return explain(error);
  }
}

/** Changes the shops an account works in. The owner's, like every account change. */
export async function shopsAction(
  _prev: UserFormState,
  formData: FormData,
): Promise<UserFormState> {
  await assertSameOrigin();
  const auth = await authorize('users:manage');
  if (!auth.ok) return { error: 'Only the owner can change which shops someone works at.' };

  const parsed = userIdInput.safeParse({ userId: formData.get('userId') });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  const shops = shopChoiceFrom(formData);
  if (!shops) return { fieldErrors: { shops: CHOOSE_A_SHOP } };

  try {
    await setAccountShops(auth.principal, parsed.data.userId, shops);
    refresh();
    return {
      notice: 'Shops saved. Anyone signed in to a shop taken away is asked to choose again.',
    };
  } catch (error) {
    return explain(error);
  }
}

export async function statusAction(
  _prev: UserFormState,
  formData: FormData,
): Promise<UserFormState> {
  await assertSameOrigin();
  const auth = await authorize('users:suspend');
  if (!auth.ok) return { error: refusal(auth, 'users:suspend', 'suspend or restore an account') };

  const parsed = statusInput.safeParse({
    userId: formData.get('userId'),
    status: formData.get('status'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  // The database guards the last owner; nothing guards this. Suspending your
  // own account signs you out immediately and leaves you unable to undo it,
  // which is a lockout nobody intends.
  if (parsed.data.userId === auth.principal.id && parsed.data.status === 'inactive') {
    return { error: 'You cannot suspend your own account.' };
  }

  try {
    const revoked = await setUserStatus(
      auth.principal,
      parsed.data.userId,
      parsed.data.status,
      await requestMeta(),
    );
    refresh();
    return {
      notice:
        parsed.data.status === 'inactive'
          ? revoked > 0
            ? `Access suspended, and ${countOf(revoked, 'session')} ended.`
            : 'Access suspended. They were not signed in.'
          : 'Access restored.',
    };
  } catch (error) {
    return explain(error);
  }
}

export async function revokeSessionAction(
  _prev: UserFormState,
  formData: FormData,
): Promise<UserFormState> {
  await assertSameOrigin();
  const auth = await authorize('users:suspend');
  if (!auth.ok) return { error: refusal(auth, 'users:suspend', 'sign someone out') };

  const parsed = sessionInput.safeParse({
    userId: formData.get('userId'),
    sessionId: formData.get('sessionId'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    const ended = await revokeSession(
      auth.principal,
      parsed.data.userId,
      parsed.data.sessionId,
      await requestMeta(),
    );
    refresh();
    return { notice: ended ? 'Session ended.' : 'That session had already ended.' };
  } catch (error) {
    return explain(error);
  }
}

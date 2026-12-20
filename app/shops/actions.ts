'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { assertSameOrigin, authorize } from '@/lib/auth/current';
import {
  addLine,
  addShop,
  LINE_NAME_MAX,
  moveLine,
  reactivateShop,
  renameLine,
  retireShop,
  setLineActive,
  setLineHeld,
  setLineTax,
  SHOP_NAME_MAX,
  ShopRefusedError,
  updateShop,
} from '@/lib/shops/manage';
import { SHOP_TONES } from '@/lib/shops/tone';
import { hasControlCharacter, NO_CONTROL_MESSAGE } from '@/lib/revenue/schemas';
import { fieldErrorsFrom as fieldsOf } from '@/lib/form-errors';

/**
 * The owner managing shops and their counter lines.
 *
 * Asks for shops:manage, which only the owner holds; the database refuses
 * anyone else too (SC029), and refuses retiring the last trading shop
 * (SC028). What it refuses comes back as a sentence.
 */

export interface ShopFormState {
  readonly error?: string;
  readonly notice?: string;
  readonly fieldErrors?: Record<string, string>;
}

const id = z.coerce.number().int().positive();
const version = z.coerce.number().int().positive();

const shopName = z
  .string()
  .trim()
  .min(1, 'Give the shop a name.')
  .max(SHOP_NAME_MAX, `Keep the name to ${SHOP_NAME_MAX} characters.`)
  .refine((value) => !hasControlCharacter(value), NO_CONTROL_MESSAGE);

const lineName = z
  .string()
  .trim()
  .min(1, 'Give the line a name.')
  .max(LINE_NAME_MAX, `Keep the name to ${LINE_NAME_MAX} characters.`)
  .refine((value) => !hasControlCharacter(value), NO_CONTROL_MESSAGE);

const tone = z.coerce.number().int().min(1, 'Choose a colour.').max(SHOP_TONES, 'Choose a colour.');

/** The field messages, the first of them also above the form. */
function fieldErrorsFrom(error: z.ZodError): ShopFormState {
  const { fieldErrors } = fieldsOf(error);
  return { error: Object.values(fieldErrors)[0] ?? 'Check the form.', fieldErrors };
}

function explain(error: unknown): ShopFormState {
  if (error instanceof ShopRefusedError) return { error: error.message };
  throw error;
}

/** Shop names and colours show on every page, and on the sign-in page. */
function refresh(): void {
  revalidatePath('/', 'layout');
}

const OWNER_ONLY: ShopFormState = {
  error: 'Only the owner can add, rename or retire shops and their lines.',
};

async function asOwner() {
  await assertSameOrigin();
  return authorize('shops:manage');
}

export async function addShopAction(
  _prev: ShopFormState,
  formData: FormData,
): Promise<ShopFormState> {
  const auth = await asOwner();
  if (!auth.ok) return OWNER_ONLY;
  const parsed = shopName.safeParse(formData.get('name') ?? '');
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  try {
    await addShop(auth.principal, parsed.data);
  } catch (error) {
    return explain(error);
  }
  refresh();
  return { notice: `Added ${parsed.data.replace(/\s+/g, ' ')}.` };
}

const shopInput = z.object({ id, version, name: shopName, tone });

export async function updateShopAction(
  _prev: ShopFormState,
  formData: FormData,
): Promise<ShopFormState> {
  const auth = await asOwner();
  if (!auth.ok) return OWNER_ONLY;
  const parsed = shopInput.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    name: formData.get('name') ?? '',
    tone: formData.get('tone'),
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  const { id: shopId, version: opened, ...input } = parsed.data;
  try {
    await updateShop(auth.principal, shopId, opened, input);
  } catch (error) {
    return explain(error);
  }
  refresh();
  return { notice: 'Saved.' };
}

const retireInput = z.object({ id, version, retire: z.enum(['true', 'false']) });

export async function retireShopAction(
  _prev: ShopFormState,
  formData: FormData,
): Promise<ShopFormState> {
  const auth = await asOwner();
  if (!auth.ok) return OWNER_ONLY;
  const parsed = retireInput.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    retire: formData.get('retire'),
  });
  if (!parsed.success)
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  try {
    if (parsed.data.retire === 'true') {
      await retireShop(auth.principal, parsed.data.id, parsed.data.version);
    } else {
      await reactivateShop(auth.principal, parsed.data.id, parsed.data.version);
    }
  } catch (error) {
    return explain(error);
  }
  refresh();
  return {
    notice:
      parsed.data.retire === 'true'
        ? 'Retired. Its history stays; nothing new can be recorded there.'
        : 'Trading again.',
  };
}

const addLineInput = z.object({ shopId: id, name: lineName });

export async function addLineAction(
  _prev: ShopFormState,
  formData: FormData,
): Promise<ShopFormState> {
  const auth = await asOwner();
  if (!auth.ok) return OWNER_ONLY;
  const parsed = addLineInput.safeParse({
    shopId: formData.get('shopId'),
    name: formData.get('name') ?? '',
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  try {
    await addLine(auth.principal, parsed.data.shopId, parsed.data.name);
  } catch (error) {
    return explain(error);
  }
  refresh();
  return { notice: 'Line added.' };
}

const renameLineInput = z.object({ id, version, name: lineName });

export async function renameLineAction(
  _prev: ShopFormState,
  formData: FormData,
): Promise<ShopFormState> {
  const auth = await asOwner();
  if (!auth.ok) return OWNER_ONLY;
  const parsed = renameLineInput.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    name: formData.get('name') ?? '',
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  try {
    await renameLine(auth.principal, parsed.data.id, parsed.data.version, parsed.data.name);
  } catch (error) {
    return explain(error);
  }
  refresh();
  return { notice: 'Renamed.' };
}

const lineTaxInput = z.object({
  id,
  version,
  // Empty for no tax; "held" for takings held for others, such as tips.
  taxRateId: z.union([
    z.literal('').transform(() => null),
    z.literal('held'),
    z.coerce.number().int().positive(),
  ]),
});

/**
 * Says what a counter line's takings are, from now on: sales, with or
 * without a sales tax in them, or held for others such as tips (0053).
 */
export async function lineTaxAction(
  _prev: ShopFormState,
  formData: FormData,
): Promise<ShopFormState> {
  const auth = await asOwner();
  if (!auth.ok) return OWNER_ONLY;
  const parsed = lineTaxInput.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    taxRateId: formData.get('taxRateId') ?? '',
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  const { id: lineId, version: lineVersion, taxRateId } = parsed.data;
  try {
    if (taxRateId === 'held') await setLineHeld(auth.principal, lineId, lineVersion);
    else await setLineTax(auth.principal, lineId, lineVersion, taxRateId);
  } catch (error) {
    return explain(error);
  }
  refresh();
  return {
    notice:
      taxRateId === 'held'
        ? 'Saved. Days recorded from now on hold this line’s takings for others, not as revenue.'
        : taxRateId === null
          ? 'Saved. Takings on this line carry no sales tax from now on.'
          : 'Saved. Days recorded from now on take this tax out of the line’s takings.',
  };
}

const lineStateInput = z.object({ id, version, active: z.enum(['true', 'false']) });

export async function lineActiveAction(
  _prev: ShopFormState,
  formData: FormData,
): Promise<ShopFormState> {
  const auth = await asOwner();
  if (!auth.ok) return OWNER_ONLY;
  const parsed = lineStateInput.safeParse({
    id: formData.get('id'),
    version: formData.get('version'),
    active: formData.get('active'),
  });
  if (!parsed.success)
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  try {
    await setLineActive(
      auth.principal,
      parsed.data.id,
      parsed.data.version,
      parsed.data.active === 'true',
    );
  } catch (error) {
    return explain(error);
  }
  refresh();
  return {};
}

const moveInput = z.object({ id, direction: z.enum(['up', 'down']) });

export async function moveLineAction(
  _prev: ShopFormState,
  formData: FormData,
): Promise<ShopFormState> {
  const auth = await asOwner();
  if (!auth.ok) return OWNER_ONLY;
  const parsed = moveInput.safeParse({
    id: formData.get('id'),
    direction: formData.get('direction'),
  });
  if (!parsed.success)
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  try {
    await moveLine(auth.principal, parsed.data.id, parsed.data.direction);
  } catch (error) {
    return explain(error);
  }
  refresh();
  return {};
}

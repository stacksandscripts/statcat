'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { assertSameOrigin, authorize } from '@/lib/auth/current';
import {
  removeLogo,
  replaceLogo,
  saveBusinessSettings,
  saveFeatures,
  saveDefaultTaxRate,
  saveInvoiceDetails,
  saveInvoiceNumbering,
  SettingsRefusedError,
} from '@/lib/settings/business';
import { invoiceDetailsInput, invoiceNumberingInput } from '@/lib/revenue/schemas';
import {
  asGramsPerOunce,
  FEATURES,
  featuresProblem,
  isAccent,
  isDayEndsHour,
  isCurrency,
  isLocale,
  LOGO_MAX_BYTES,
  LOGO_TYPES,
  NAME_MAX,
  SHORT_NAME_MAX,
  type Features,
  type LogoType,
} from '@/lib/settings/options';
import {
  addTaxRate,
  taxRateInput,
  TaxRateRefusedError,
  updateTaxRate,
} from '@/lib/settings/tax-rates';
import { requestUpdate, UpdateRefusedError } from '@/lib/release/request';
import { fieldErrorsFrom as fieldsOf } from '@/lib/form-errors';

/**
 * The owner saving the business settings and its logo.
 *
 * Asks for settings:edit, which only the owner holds; the database refuses
 * anyone else too (SC023), and fixes the currency and the ounce once they
 * have been used (SC025, SC024). What it refuses comes back as a sentence.
 */

export interface SettingsFormState {
  readonly error?: string;
  readonly notice?: string;
  readonly fieldErrors?: Record<string, string>;
}

const version = z.coerce.number().int().min(0);

const settingsInput = z.object({
  version,
  name: z
    .string()
    .trim()
    .min(1, 'Enter the business’s name.')
    .max(NAME_MAX, `Keep the name to ${NAME_MAX} characters.`),
  shortName: z
    .string()
    .trim()
    .max(SHORT_NAME_MAX, `Keep the short name to ${SHORT_NAME_MAX} characters.`)
    .transform((value) => (value === '' ? null : value)),
  currency: z.string().refine(isCurrency, 'Choose a currency from the list.'),
  locale: z.string().refine(isLocale, 'Choose a number format from the list.'),
  timezone: z
    .string()
    .trim()
    .min(1, 'Choose a timezone.')
    .refine((value) => {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: value });
        return true;
      } catch {
        return false;
      }
    }, 'Choose a timezone from the list.'),
  dayEndsHour: z.string().transform((value, context) => {
    const hour = /^[0-9]{1,2}$/.test(value) ? Number(value) : NaN;
    if (!isDayEndsHour(hour)) {
      context.addIssue({ code: 'custom', message: 'Choose when the day ends from the list.' });
      return z.NEVER;
    }
    return hour;
  }),
  gramsPerOunce: z.string().transform((value, context) => {
    const ounce = asGramsPerOunce(value);
    if (ounce === null) {
      context.addIssue({ code: 'custom', message: 'Choose 28 g or 28.35 g.' });
      return z.NEVER;
    }
    return ounce;
  }),
  accent: z.string().refine(isAccent, 'Choose an accent colour.'),
});

/** The field messages, with a line above the form pointing at them. */
function fieldErrorsFrom(error: z.ZodError): SettingsFormState {
  return { error: 'Check the highlighted fields.', ...fieldsOf(error) };
}

function explain(error: unknown): SettingsFormState {
  if (error instanceof SettingsRefusedError) return { error: error.message };
  throw error;
}

/** Every page names the business and formats its money, so all of them. */
function refresh(): void {
  revalidatePath('/', 'layout');
}

export async function saveSettingsAction(
  _prev: SettingsFormState,
  formData: FormData,
): Promise<SettingsFormState> {
  await assertSameOrigin();
  const auth = await authorize('settings:edit');
  if (!auth.ok) return { error: 'Only the owner can change the business settings.' };

  const parsed = settingsInput.safeParse({
    version: formData.get('version'),
    name: formData.get('name') ?? '',
    shortName: formData.get('shortName') ?? '',
    currency: formData.get('currency') ?? '',
    locale: formData.get('locale') ?? '',
    timezone: formData.get('timezone') ?? '',
    dayEndsHour: formData.get('dayEndsHour') ?? '',
    gramsPerOunce: formData.get('gramsPerOunce') ?? '',
    accent: formData.get('accent') ?? '',
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  const { version: opened, ...input } = parsed.data;
  if (input.shortName !== null && input.shortName === input.name) input.shortName = null;

  try {
    await saveBusinessSettings(auth.principal, input, opened);
  } catch (error) {
    return explain(error);
  }
  refresh();
  return { notice: 'Settings saved.' };
}

/**
 * Which features the business uses. A ticked box sends "on"; an unticked one
 * sends nothing, so every feature the form does not name is switched off.
 */
export async function saveFeaturesAction(
  _prev: SettingsFormState,
  formData: FormData,
): Promise<SettingsFormState> {
  await assertSameOrigin();
  const auth = await authorize('settings:edit');
  if (!auth.ok) return { error: 'Only the owner can choose the business’s features.' };

  const opened = version.safeParse(formData.get('version'));
  if (!opened.success)
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  const features = Object.fromEntries(
    FEATURES.map(({ key }) => [key, formData.get(`feature-${key}`) === 'on']),
  ) as Record<keyof Features, boolean>;
  const problem = featuresProblem(features);
  if (problem) {
    return { error: problem.message, fieldErrors: { [`feature-${problem.key}`]: problem.message } };
  }

  try {
    await saveFeatures(auth.principal, features, opened.data);
  } catch (error) {
    return explain(error);
  }
  refresh();
  return { notice: 'Features saved.' };
}

/**
 * How invoices are numbered: the prefix and the first number. Invoices
 * already issued keep theirs, and a first number at or below the highest
 * issued changes nothing until the series passes it.
 */
export async function saveInvoiceNumberingAction(
  _prev: SettingsFormState,
  formData: FormData,
): Promise<SettingsFormState> {
  await assertSameOrigin();
  const auth = await authorize('settings:edit');
  if (!auth.ok) return { error: 'Only the owner can change how invoices are numbered.' };

  const opened = version.safeParse(formData.get('version'));
  if (!opened.success)
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  const parsed = invoiceNumberingInput.safeParse({
    invoicePrefix: formData.get('invoicePrefix') ?? '',
    invoiceStart: formData.get('invoiceStart') ?? '',
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await saveInvoiceNumbering(auth.principal, parsed.data, opened.data);
  } catch (error) {
    return explain(error);
  }
  refresh();
  return { notice: 'Invoice numbering saved.' };
}

/**
 * Who the business is on an invoice it sends: its legal name, address, how
 * to reach it, its tax number, how to pay it and a closing note. Invoices
 * already issued keep the details they were issued with.
 */
export async function saveInvoiceDetailsAction(
  _prev: SettingsFormState,
  formData: FormData,
): Promise<SettingsFormState> {
  await assertSameOrigin();
  const auth = await authorize('settings:edit');
  if (!auth.ok) return { error: 'Only the owner can change what invoices say about the business.' };

  const opened = version.safeParse(formData.get('version'));
  if (!opened.success)
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  const fields = Object.fromEntries(
    [
      'legalName',
      'address',
      'phone',
      'email',
      'taxNumber',
      'paymentInstructions',
      'invoiceFooter',
    ].map((key) => [key, formData.get(key) ?? '']),
  );
  const parsed = invoiceDetailsInput.safeParse(fields);
  if (!parsed.success) return fieldErrorsFrom(parsed.error);

  try {
    await saveInvoiceDetails(auth.principal, parsed.data, opened.data);
  } catch (error) {
    return explain(error);
  }
  refresh();
  return { notice: 'Invoice details saved. Invoices issued from now on print them.' };
}

/** A new sales tax rate (migration 0016). Owner only. */
export async function addTaxRateAction(
  _prev: SettingsFormState,
  formData: FormData,
): Promise<SettingsFormState> {
  await assertSameOrigin();
  const auth = await authorize('settings:edit');
  if (!auth.ok) return { error: 'Only the owner can change the sales tax rates.' };

  const parsed = taxRateInput.safeParse({
    name: formData.get('name') ?? '',
    percent: formData.get('percent') ?? '',
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  try {
    const added = await addTaxRate(auth.principal, parsed.data);
    refresh();
    return { notice: `${added.name} added. Choose it on an invoice to charge it.` };
  } catch (error) {
    if (error instanceof TaxRateRefusedError) return { error: error.message };
    throw error;
  }
}

/** A rate renamed, repriced, or switched off or on, at the version it was opened at. */
export async function updateTaxRateAction(
  _prev: SettingsFormState,
  formData: FormData,
): Promise<SettingsFormState> {
  await assertSameOrigin();
  const auth = await authorize('settings:edit');
  if (!auth.ok) return { error: 'Only the owner can change the sales tax rates.' };

  const id = z.coerce.number().int().positive().safeParse(formData.get('id'));
  const opened = z.coerce.number().int().positive().safeParse(formData.get('version'));
  if (!id.success || !opened.success)
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  const parsed = taxRateInput.safeParse({
    name: formData.get('name') ?? '',
    percent: formData.get('percent') ?? '',
  });
  if (!parsed.success) return fieldErrorsFrom(parsed.error);
  try {
    const saved = await updateTaxRate(auth.principal, id.data, opened.data, {
      ...parsed.data,
      isActive: formData.get('isActive') === 'on',
    });
    refresh();
    return {
      notice: saved.isActive
        ? `${saved.name} saved. Invoices already issued keep the rate they were issued at.`
        : `${saved.name} switched off. Invoices already issued keep it.`,
    };
  } catch (error) {
    if (error instanceof TaxRateRefusedError) return { error: error.message };
    throw error;
  }
}

/** The rate a new invoice starts with, or none, and whether prices include tax. */
export async function saveDefaultTaxRateAction(
  _prev: SettingsFormState,
  formData: FormData,
): Promise<SettingsFormState> {
  await assertSameOrigin();
  const auth = await authorize('settings:edit');
  if (!auth.ok) return { error: 'Only the owner can change the sales tax rates.' };

  const opened = version.safeParse(formData.get('version'));
  const raw = String(formData.get('defaultTaxRateId') ?? '');
  const chosen = raw === '' ? null : Number(raw);
  if (!opened.success || (chosen !== null && !(Number.isInteger(chosen) && chosen > 0))) {
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  }
  try {
    await saveDefaultTaxRate(
      auth.principal,
      chosen,
      formData.get('pricesIncludeTax') === 'included',
      opened.data,
    );
  } catch (error) {
    return explain(error);
  }
  refresh();
  return { notice: 'Sales tax choices saved. Sales already recorded keep the tax they had.' };
}

/** What a file's first bytes say it is; its claimed type is only a claim. */
function sniff(bytes: Buffer): LogoType | null {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export async function uploadLogoAction(
  _prev: SettingsFormState,
  formData: FormData,
): Promise<SettingsFormState> {
  await assertSameOrigin();
  const auth = await authorize('settings:edit');
  if (!auth.ok) return { error: 'Only the owner can change the logo.' };

  const opened = version.safeParse(formData.get('version'));
  const file = formData.get('logo');
  if (!opened.success || !(file instanceof File) || file.size === 0) {
    return { error: 'Choose an image to upload.', fieldErrors: { logo: 'Choose an image.' } };
  }
  if (opened.data === 0) {
    return { error: 'Save the business settings once before adding a logo.' };
  }
  if (file.size > LOGO_MAX_BYTES) {
    return {
      error: 'That image is larger than 512 KB.',
      fieldErrors: { logo: 'Choose an image of 512 KB or less.' },
    };
  }
  const bytes = Buffer.from(await file.arrayBuffer());
  const contentType = sniff(bytes);
  if (!contentType || !(LOGO_TYPES as readonly string[]).includes(contentType)) {
    return {
      error: 'That file is not a PNG, JPEG or WebP image.',
      fieldErrors: { logo: 'Choose a PNG, JPEG or WebP image.' },
    };
  }

  try {
    await replaceLogo(auth.principal, { contentType, bytes }, opened.data);
  } catch (error) {
    return explain(error);
  }
  refresh();
  return { notice: 'Logo saved.' };
}

export async function removeLogoAction(
  _prev: SettingsFormState,
  formData: FormData,
): Promise<SettingsFormState> {
  await assertSameOrigin();
  const auth = await authorize('settings:edit');
  if (!auth.ok) return { error: 'Only the owner can change the logo.' };

  const opened = version.safeParse(formData.get('version'));
  if (!opened.success)
    return { error: 'This page is out of date, so nothing was saved. Reload it and try again.' };
  try {
    await removeLogo(auth.principal, opened.data);
  } catch (error) {
    return explain(error);
  }
  refresh();
  return { notice: 'Logo removed. The name is shown in its place.' };
}

/** Asks the install machine to install the release the page offered. */
export async function requestUpdateAction(
  _prev: SettingsFormState,
  formData: FormData,
): Promise<SettingsFormState> {
  await assertSameOrigin();
  const auth = await authorize('settings:edit');
  if (!auth.ok) return { error: 'Only the owner can update Statcat.' };
  const target = formData.get('target');
  try {
    await requestUpdate(auth.principal, typeof target === 'string' ? target : '');
  } catch (error) {
    if (error instanceof UpdateRefusedError) return { error: error.message };
    throw error;
  }
  revalidatePath('/settings');
  return {};
}

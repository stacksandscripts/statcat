import { z } from 'zod';
import { getPool } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import type { Principal } from '@/lib/auth/authorize';

/**
 * Sales tax rates (migration 0016): what an invoice can charge, set by the
 * owner in Settings. An issued invoice keeps the name and percent it was
 * issued with, so a rate can be renamed or repriced freely; one no longer
 * charged is switched off, never deleted.
 */

export interface TaxRate {
  readonly id: number;
  readonly name: string;
  /** Percent, up to three decimals: 8.875 is 8.875%. */
  readonly percent: number;
  readonly isActive: boolean;
  readonly version: number;
}

/** A rate as the owner types it. */
export const taxRateInput = z.object({
  name: z
    .string({ error: 'Name the tax.' })
    .trim()
    .min(1, 'Name the tax.')
    .max(40, 'Keep the name to 40 characters or fewer.'),
  percent: z
    .string({ error: 'Enter the percent.' })
    .trim()
    .regex(/^\d{1,3}(\.\d{1,3})?$/, 'Enter the percent as a number, with at most three decimals.')
    .refine(
      (value) => Number(value) > 0 && Number(value) <= 100,
      'Enter a percent above 0 and up to 100.',
    ),
});

export type TaxRateInput = z.infer<typeof taxRateInput>;

/** Why a rate was not saved. */
export type TaxRateRefusal = 'owner_only' | 'name_taken' | 'stale';

export const TAX_RATE_REFUSAL_MESSAGES: Record<TaxRateRefusal, string> = {
  owner_only: 'Only the owner can change the sales tax rates.',
  name_taken: 'A tax with that name already exists. Change that one, or use another name.',
  stale:
    'Someone else changed this tax while you had it open, so nothing was saved. Reload the page to see their version, then make your change again.',
};

export class TaxRateRefusedError extends Error {
  readonly reason: TaxRateRefusal;

  constructor(reason: TaxRateRefusal) {
    super(TAX_RATE_REFUSAL_MESSAGES[reason]);
    this.name = 'TaxRateRefusedError';
    this.reason = reason;
  }
}

function refused(error: unknown): never {
  const { code, constraint } = (error ?? {}) as { code?: string; constraint?: string };
  if (code === 'SC023') throw new TaxRateRefusedError('owner_only');
  if (code === '23505' && constraint === 'tax_rates_name_uq') {
    throw new TaxRateRefusedError('name_taken');
  }
  throw error;
}

const COLUMNS = `id::int, name, percent::float8 AS percent, is_active AS "isActive", version`;

/** Every rate, those charged now first, by name. */
export async function listTaxRates(): Promise<TaxRate[]> {
  const { rows } = await getPool().query<TaxRate>(
    `SELECT ${COLUMNS} FROM tax_rates ORDER BY is_active DESC, lower(name), id`,
  );
  return rows;
}

/** Adds a rate, charged from now on. Owner only (SC023). */
export async function addTaxRate(principal: Principal, input: TaxRateInput): Promise<TaxRate> {
  return withActor(principal, async (client) => {
    try {
      const { rows } = await client.query<TaxRate>(
        `INSERT INTO tax_rates (name, percent, created_by, updated_by)
         VALUES ($1, $2::numeric, $3, $3) RETURNING ${COLUMNS}`,
        [input.name, input.percent, principal.id],
      );
      return rows[0]!;
    } catch (error) {
      refused(error);
    }
  });
}

/**
 * Changes a rate at the version it was opened at: its name, its percent, or
 * whether it is still charged. Invoices already issued keep what they were
 * issued with; a draft takes the rate as it is when issued.
 */
export async function updateTaxRate(
  principal: Principal,
  id: number,
  version: number,
  change: TaxRateInput & { readonly isActive: boolean },
): Promise<TaxRate> {
  return withActor(principal, async (client) => {
    try {
      const { rows } = await client.query<TaxRate>(
        `UPDATE tax_rates SET name = $3, percent = $4::numeric, is_active = $5, updated_by = $6
          WHERE id = $1 AND version = $2 RETURNING ${COLUMNS}`,
        [id, version, change.name, change.percent, change.isActive, principal.id],
      );
      if (!rows[0]) throw new TaxRateRefusedError('stale');
      return rows[0];
    } catch (error) {
      if (error instanceof TaxRateRefusedError) throw error;
      refused(error);
    }
  });
}

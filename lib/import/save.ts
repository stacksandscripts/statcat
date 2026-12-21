import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { getPool } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import { require_, type Principal } from '@/lib/auth/authorize';
import { listRevenueLines } from '@/lib/revenue/lines';
import { listExpenseCategories } from '@/lib/revenue/queries';
import { listPayees } from '@/lib/revenue/payees';
import { listStaff } from '@/lib/revenue/staff';
import { writeCounterLines, writeExpenseRow, writeRevenueRow } from '@/lib/revenue/mutations';
import {
  ClosedPeriodError,
  DuplicateDateError,
  LedgerRefusalError,
  translateDatabaseError,
} from '@/lib/revenue/errors';
import type { ExpenseImportRow, ImportCheck, ImportContext, RevenueImportRow } from './check';

/**
 * Saving a checked CSV file (Phase 5).
 *
 * The whole file is written in one transaction: every row or none. The
 * database checks each row as it always does (closed periods, a day recorded
 * twice, payees and staff for the category, retired shops), and a refusal on
 * any row rolls back the rest and names that row.
 *
 * Each row is an ordinary entry, written as the person importing, so the
 * audit trail records them, with "Imported from <file>" as the reason, and
 * each can be corrected or voided on the Corrections page like any other.
 */

/** What a file is checked against, read for one shop. */
export async function loadImportContext(shopId: number): Promise<ImportContext> {
  const [lines, categories, payees, staff, days] = await Promise.all([
    listRevenueLines(shopId),
    listExpenseCategories(),
    listPayees(),
    listStaff(shopId),
    getPool().query<{ day: string }>(
      `SELECT to_char(business_date, 'YYYY-MM-DD') AS day
         FROM daily_revenue WHERE shop_id = $1 AND voided_at IS NULL`,
      [shopId],
    ),
  ]);
  return {
    lines,
    categories: categories.map((c) => ({ id: Number(c.id), name: c.name, paysStaff: c.paysStaff })),
    payees,
    staff,
    recordedDays: new Set(days.rows.map((row) => row.day)),
  };
}

/** A row the database refused, which stopped the whole file. */
export class ImportRowRefusedError extends Error {
  readonly line: number;

  constructor(line: number, message: string) {
    super(message);
    this.name = 'ImportRowRefusedError';
    this.line = line;
  }
}

/** The same file sent twice, for example by a second click: the first one saved it. */
export class AlreadyImportedError extends Error {
  constructor() {
    super('This file was already imported. Nothing was added a second time.');
    this.name = 'AlreadyImportedError';
  }
}

/**
 * A row's idempotency key: the same for the same import and row, so sending
 * the same import again finds its rows rather than adding them twice.
 */
export function rowKey(importKey: string, line: number): string {
  const hex = createHash('sha256').update(`${importKey}:${line}`).digest('hex');
  // Shaped as a version 4 UUID, which is what the column holds.
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}

function explainRow(error: unknown, row: { line: number; businessDate: string }): never {
  try {
    translateDatabaseError(error, row.businessDate);
  } catch (translated) {
    if (translated instanceof DuplicateDateError) {
      throw new ImportRowRefusedError(row.line, translated.message);
    }
    if (translated instanceof ClosedPeriodError) {
      throw new ImportRowRefusedError(
        row.line,
        `${translated.message} Reopen the period under Periods, then import the file again.`,
      );
    }
    if (translated instanceof LedgerRefusalError) {
      throw new ImportRowRefusedError(row.line, translated.message);
    }
    throw translated;
  }
}

async function insertRevenue(
  client: PoolClient,
  principal: Principal,
  shopId: number,
  importKey: string,
  row: RevenueImportRow,
): Promise<boolean> {
  try {
    const id = await writeRevenueRow(client, principal.id, shopId, {
      businessDate: row.businessDate,
      amountCents: row.amountCents,
      notes: row.notes,
      idempotencyKey: rowKey(importKey, row.line),
    });
    if (id === null) return false;
    await writeCounterLines(client, principal, id, row.lines);
    return true;
  } catch (error) {
    explainRow(error, row);
  }
}

async function insertExpense(
  client: PoolClient,
  principal: Principal,
  shopId: number,
  importKey: string,
  row: ExpenseImportRow,
): Promise<boolean> {
  try {
    const id = await writeExpenseRow(client, principal.id, shopId, {
      businessDate: row.businessDate,
      amountCents: row.amountCents,
      categoryId: row.categoryId,
      notes: row.notes,
      idempotencyKey: rowKey(importKey, row.line),
      staffId: row.staffId,
      payeeId: row.payeeId,
    });
    return id !== null;
  } catch (error) {
    explainRow(error, row);
  }
}

/**
 * Writes every row of a checked file, or none. Returns how many were written.
 *
 * Refuses a file that still has problems: the caller checks first, and this
 * is the second line.
 */
export async function saveImport(
  principal: Principal,
  shopId: number,
  checked: ImportCheck,
  options: { readonly importKey: string; readonly fileName: string },
): Promise<number> {
  require_(principal, 'entries:import');
  if (checked.problems.length > 0 || checked.rows.length === 0) {
    throw new Error('Only a file with no problems can be imported.');
  }
  const reason = `Imported from ${options.fileName}`.slice(0, 200);

  return withActor(
    principal,
    async (client) => {
      let written = 0;
      if (checked.kind === 'revenue') {
        for (const row of checked.rows) {
          if (await insertRevenue(client, principal, shopId, options.importKey, row)) written++;
        }
      } else {
        for (const row of checked.rows) {
          if (await insertExpense(client, principal, shopId, options.importKey, row)) written++;
        }
      }
      // Every row already there under this import's keys: the same import, sent again.
      if (written === 0) throw new AlreadyImportedError();
      return written;
    },
    { reason },
  );
}

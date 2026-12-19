import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { AuthorizationError, type Principal } from '@/lib/auth/authorize';
import { addBuyer } from '@/lib/revenue/buyers';
import {
  addCashLoan,
  addLoanRepayment,
  correctCashLoan,
  correctExpense,
  correctLoanRepayment,
  voidRow,
  writeOffCashLoan,
} from '@/lib/revenue/mutations';
import { getCashLoans, getLoanTotals, getRecentRepayments } from '@/lib/revenue/loans';
import { getDay, getRecentDays } from '@/lib/revenue/queries';
import { getExpensesByCategory, getPeriods, getTotals } from '@/lib/reporting/queries';
import { getRangeBreakdown } from '@/lib/reporting/summary';
import { mergeReferenceRows } from '@/lib/revenue/reference-data';
import { loadCorrectable } from '@/lib/corrections/entries';
import { LedgerRefusalError } from '@/lib/revenue/errors';
import { closeDatabase } from '@/lib/db/client';
import { deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';

/**
 * Cash loans against a real database: what the shop lends is neither revenue
 * nor expense; only interest received is revenue, and only the principal a
 * written-off loan never returned is an expense.
 *
 * Its own shop, so the closed periods other files create never refuse a
 * repayment here, and every figure read back is this file's alone. Dates are
 * far in the future and unique to the run.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FIXTURE = 'Cash Loan Fixture';

let owner: Pool;
let shopId: number;
let admin: Principal;
let member: Principal;
const userIds: string[] = [];

const RUN_OFFSET = Math.floor(Math.random() * 2000);
let dayCounter = 0;
/** A run of days to itself: lent on the first, repaid and written off after. */
function nextWeek(): string[] {
  dayCounter += 7;
  const base = Date.UTC(2170, 0, 1) + (RUN_OFFSET * 7 + dayCounter) * 86_400_000;
  return Array.from({ length: 7 }, (_, i) =>
    new Date(base + i * 86_400_000).toISOString().slice(0, 10),
  );
}

async function makeUser(role: 'member' | 'admin'): Promise<Principal> {
  const email = `loans-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  userIds.push(rows[0]!.id);
  return {
    id: rows[0]!.id,
    email,
    displayName: null,
    role,
    status: 'active',
    mustChangePassword: false,
  };
}

/** Everything this file's shop holds. Only the owner can lift the delete guards. */
async function clearFixture(): Promise<void> {
  if (!shopId) return;
  for (const [table, where] of [
    ['loan_repayments', 'shop_id = $1'],
    ['expenses', 'shop_id = $1'],
    ['cash_loans', 'shop_id = $1'],
  ] as const) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    try {
      await owner.query(`DELETE FROM ${table} WHERE ${where}`, [shopId]);
    } finally {
      await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
    }
  }
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  try {
    await owner.query(
      `DELETE FROM revenue_audit
       WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = $1::text`,
      [shopId],
    );
  } finally {
    await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  }
  await deleteUnreferencedLookups(owner);
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 2 });
  await owner.query(
    `INSERT INTO shops (name)
     SELECT $1 WHERE NOT EXISTS (SELECT 1 FROM shops WHERE name = $1)`,
    [FIXTURE],
  );
  const shop = await owner.query<{ id: number }>(
    'SELECT min(id)::int AS id FROM shops WHERE name = $1',
    [FIXTURE],
  );
  shopId = shop.rows[0]!.id;
  await clearFixture();
  admin = await makeUser('admin');
  member = await makeUser('member');
});

afterAll(async () => {
  await clearFixture();
  if (userIds.length) {
    await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]);
  }
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

async function borrower(name = `Borrower ${randomUUID().slice(0, 8)}`): Promise<number> {
  return (await addBuyer(admin, shopId, name)).id;
}

async function lend(
  businessDate: string,
  principalCents: number,
  interestCents = 0,
  buyerId?: number,
): Promise<number> {
  return addCashLoan(admin, shopId, {
    businessDate,
    buyerId: buyerId ?? (await borrower()),
    principalCents,
    interestCents,
    dueDate: null,
    notes: null,
    idempotencyKey: randomUUID(),
  });
}

async function repay(loanId: number, businessDate: string, amountCents: number): Promise<number> {
  return addLoanRepayment(admin, shopId, {
    loanId,
    businessDate,
    amountCents,
    notes: null,
    idempotencyKey: randomUUID(),
  });
}

async function versionOf(table: string, id: number): Promise<number> {
  const { rows } = await owner.query<{ version: number }>(
    `SELECT version FROM ${table} WHERE id = $1`,
    [id],
  );
  return rows[0]!.version;
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(LedgerRefusalError);
  return (error as LedgerRefusalError).reason;
}

describe('lending and being paid back', () => {
  it('is neither revenue nor expense', async () => {
    const [out, back] = nextWeek() as [string, string];
    const loan = await lend(out, 500_00);
    await repay(loan, back, 500_00);

    const totals = await getTotals(shopId, out, back);
    expect(totals.totalRevenueCents).toBe(0);
    expect(totals.expensesCents).toBe(0);
    expect(totals.netCents).toBe(0);
    expect(totals.tradingDays).toBe(0);

    const repaidLoans = await getCashLoans(shopId, 'repaid');
    expect(repaidLoans.find((row) => row.id === loan)).toMatchObject({
      repaidCents: 500_00,
      outstandingCents: 0,
      interestReceivedCents: 0,
    });
  });

  it('counts interest as revenue only once the amount lent is back', async () => {
    const [out, first, second, third] = nextWeek() as [string, string, string, string];
    const loan = await lend(out, 500_00, 50_00);

    // $300 back: all of it principal.
    await repay(loan, first, 300_00);
    // $230 back: $200 finishes the principal, $30 is interest.
    await repay(loan, second, 230_00);
    // $20 back: all interest, and the loan is paid off.
    await repay(loan, third, 20_00);

    expect((await getDay(shopId, first)).interestRevenueCents).toBe(0);
    const secondDay = await getDay(shopId, second);
    expect(secondDay.interestRevenueCents).toBe(30_00);
    expect(secondDay.totalRevenueCents).toBe(30_00);
    expect((await getDay(shopId, third)).interestRevenueCents).toBe(20_00);

    const totals = await getTotals(shopId, out, third);
    expect(totals.interestRevenueCents).toBe(50_00);
    expect(totals.totalRevenueCents).toBe(50_00);
    expect(totals.netCents).toBe(50_00);
    // Days interest arrived on are days money came in.
    expect(totals.tradingDays).toBe(2);

    const periods = await getPeriods(shopId, out, third, 'day');
    expect(periods.map((period) => period.interestRevenueCents)).toEqual([0, 0, 30_00, 20_00]);

    const breakdown = await getRangeBreakdown(shopId, out, third);
    expect(breakdown.interestRevenueCents).toBe(50_00);
    expect(breakdown.totalRevenueCents).toBe(50_00);

    const recent = await getRecentDays(shopId, 4, third);
    expect(recent.map((day) => day.interestRevenueCents)).toEqual([20_00, 30_00, 0, 0]);
    expect(recent[1]!.traded).toBe(true);

    const repayments = await getRecentRepayments(shopId, 50);
    expect(repayments.filter((row) => row.loanId === loan).map((row) => row.interestCents)).toEqual(
      [20_00, 30_00, 0],
    );
  });

  it('moves the interest when an earlier repayment is voided', async () => {
    const [out, first, second] = nextWeek() as [string, string, string];
    const loan = await lend(out, 100_00, 10_00);
    const early = await repay(loan, first, 60_00);
    await repay(loan, second, 50_00);
    expect((await getDay(shopId, second)).interestRevenueCents).toBe(10_00);

    await voidRow(admin, shopId, 'loan_repayments', early, 1, 'Never arrived', first);
    // Only $50 is back now, short of the $100 lent: no interest yet.
    expect((await getDay(shopId, second)).interestRevenueCents).toBe(0);
  });

  it('refuses a repayment past what is owed', async () => {
    const [out, back] = nextWeek() as [string, string];
    const loan = await lend(out, 100_00, 5_00);
    await repay(loan, back, 100_00);
    expect(await refusal(repay(loan, back, 5_01))).toBe('loan_overpayment');
    await repay(loan, back, 5_00);
  });

  it('is for administrators and the owner only', async () => {
    const [out] = nextWeek() as [string];
    const buyerId = await borrower();
    await expect(
      addCashLoan(member, shopId, {
        businessDate: out,
        buyerId,
        principalCents: 100_00,
        interestCents: 0,
        dueDate: null,
        notes: null,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });

  it('totals what is out, overdue and earned', async () => {
    const before = await getLoanTotals(shopId);
    const [out, back] = nextWeek() as [string, string];
    const loan = await lend(out, 200_00, 20_00);
    await repay(loan, back, 150_00);

    const after = await getLoanTotals(shopId);
    expect(after.outstandingCents - before.outstandingCents).toBe(70_00);
    expect(after.principalOutCents - before.principalOutCents).toBe(50_00);
    expect(after.openLoans - before.openLoans).toBe(1);
  });
});

describe('writing a loan off', () => {
  it('books the principal never recovered as a bad debt, and nothing else', async () => {
    const [out, back, gaveUp] = nextWeek() as [string, string, string];
    const loan = await lend(out, 500_00, 100_00);
    await repay(loan, back, 200_00);

    const lost = await writeOffCashLoan(
      admin,
      shopId,
      loan,
      await versionOf('cash_loans', loan),
      'Moved away',
      gaveUp,
    );
    // $300 of the $500 lent; the $100 interest never earned is not a loss.
    expect(lost).toBe(300_00);

    const totals = await getTotals(shopId, gaveUp, gaveUp);
    expect(totals.expensesCents).toBe(300_00);
    expect(totals.netCents).toBe(-300_00);
    const categories = await getExpensesByCategory(shopId, gaveUp, gaveUp);
    expect(categories).toEqual([{ categoryName: 'Bad debt', amountCents: 300_00, entryCount: 1 }]);

    const written = (await getCashLoans(shopId, 'written_off')).find((row) => row.id === loan);
    expect(written).toMatchObject({ badDebtCents: 300_00, writeOffReason: 'Moved away' });
    expect((await getCashLoans(shopId, 'open')).some((row) => row.id === loan)).toBe(false);
  });

  it('books nothing when the amount lent came back', async () => {
    const [out, back, gaveUp] = nextWeek() as [string, string, string];
    const loan = await lend(out, 100_00, 25_00);
    await repay(loan, back, 100_00);

    const lost = await writeOffCashLoan(
      admin,
      shopId,
      loan,
      await versionOf('cash_loans', loan),
      'Interest forgiven',
      gaveUp,
    );
    expect(lost).toBe(0);
    expect((await getTotals(shopId, gaveUp, gaveUp)).expensesCents).toBe(0);
  });

  it('fixes the loan, its repayments and its bad debt from then on', async () => {
    const [out, back, gaveUp] = nextWeek() as [string, string, string];
    const loan = await lend(out, 400_00);
    const repayment = await repay(loan, back, 100_00);
    await writeOffCashLoan(
      admin,
      shopId,
      loan,
      await versionOf('cash_loans', loan),
      'Gone',
      gaveUp,
    );

    // No more money against it, and what was repaid cannot move.
    expect(await refusal(repay(loan, gaveUp, 10_00))).toBe('loan_closed');
    expect(
      await refusal(
        correctLoanRepayment(
          admin,
          shopId,
          { id: repayment, version: 1, amountCents: 50_00, notes: null },
          back,
          'Typo',
        ),
      ),
    ).toBe('loan_closed');
    expect(
      await refusal(voidRow(admin, shopId, 'loan_repayments', repayment, 1, 'Mistake', back)),
    ).toBe('loan_closed');

    // The bad debt changes with its loan only.
    const { rows } = await owner.query<{ id: number; version: number; category_id: number }>(
      'SELECT id::int, version, category_id::int FROM expenses WHERE cash_loan_id = $1',
      [loan],
    );
    const badDebt = rows[0]!;
    expect(
      await refusal(
        correctExpense(
          admin,
          shopId,
          {
            id: badDebt.id,
            version: badDebt.version,
            amountCents: 1_00,
            categoryId: badDebt.category_id,
            notes: null,
          },
          gaveUp,
          'Smaller',
        ),
      ),
    ).toBe('bad_debt_fixed');
    expect(
      await refusal(
        voidRow(admin, shopId, 'expenses', badDebt.id, badDebt.version, 'Undo', gaveUp),
      ),
    ).toBe('bad_debt_fixed');

    // The correction pages say so before anyone tries.
    expect((await loadCorrectable(shopId, 'expense', badDebt.id))?.closedBecause).toMatch(
      /bad debt of a written-off cash loan/,
    );
    expect((await loadCorrectable(shopId, 'loan-repayment', repayment))?.closedBecause).toMatch(
      /written off/,
    );
    expect((await loadCorrectable(shopId, 'cash-loan', loan))?.closedBecause).toMatch(
      /loan has been written off/,
    );
  });
});

describe('correcting a loan', () => {
  it('refuses to void a loan that has been repaid against', async () => {
    const [out, back] = nextWeek() as [string, string];
    const loan = await lend(out, 100_00);
    await repay(loan, back, 10_00);
    expect(await refusal(voidRow(admin, shopId, 'cash_loans', loan, 1, 'Mistake', out))).toBe(
      'loan_has_repayments',
    );
  });

  it('refuses to make a loan smaller than what came back', async () => {
    const [out, back] = nextWeek() as [string, string];
    const buyerId = await borrower();
    const loan = await lend(out, 100_00, 0, buyerId);
    await repay(loan, back, 80_00);
    expect(
      await refusal(
        correctCashLoan(
          admin,
          shopId,
          {
            id: loan,
            version: 1,
            businessDate: out,
            buyerId,
            principalCents: 70_00,
            interestCents: 0,
            dueDate: null,
            notes: null,
          },
          'Was less',
        ),
      ),
    ).toBe('loan_below_repaid');

    // Adding interest is a correction like any other, and is kept with its reason.
    await correctCashLoan(
      admin,
      shopId,
      {
        id: loan,
        version: 1,
        businessDate: out,
        buyerId,
        principalCents: 100_00,
        interestCents: 10_00,
        dueDate: null,
        notes: null,
      },
      'Interest agreed',
    );
    const { rows } = await owner.query<{ reason: string }>(
      `SELECT reason FROM revenue_audit
       WHERE table_name = 'cash_loans' AND operation = 'UPDATE' AND row_after ->> 'id' = $1::text`,
      [loan],
    );
    expect(rows.map((row) => row.reason)).toEqual(['Interest agreed']);
  });

  it("follows a borrower's loans when two names are merged", async () => {
    const [out] = nextWeek() as [string];
    const from = await borrower();
    const into = await borrower();
    const loan = await lend(out, 50_00, 0, from);
    await mergeReferenceRows(admin, 'buyer', shopId, from, into, await versionOf('buyers', from));
    const { rows } = await owner.query<{ buyer_id: number }>(
      'SELECT buyer_id::int FROM cash_loans WHERE id = $1',
      [loan],
    );
    expect(rows[0]!.buyer_id).toBe(into);
  });
});

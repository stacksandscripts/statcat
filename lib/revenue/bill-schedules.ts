import type { PoolClient } from 'pg';
import { withActor } from '@/lib/db/tx';
import { getPool } from '@/lib/db/client';
import { require_, type Principal } from '@/lib/auth/authorize';
import {
  ClosedPeriodError,
  ConcurrentEditError,
  EntryInAnotherShopError,
  EntryNotFoundAfterRetryError,
  LedgerRefusalError,
  translateDatabaseError,
} from './errors';
import { voidReason } from './mutations';
import type { BillCycle, BillScheduleInput, ScheduledBillInput, SkipPeriodInput } from './schemas';

/**
 * Repeating bills (migration 0033): rent, utilities, subscriptions and a
 * supplier's regular charges.
 *
 * A schedule is never a debt. Each period is listed on the Bills page once it
 * comes due, and someone adds it, which records an ordinary supplier bill
 * dated the period, or skips it with a reason (the owner, 2026-12-10: "list as
 * due, one tap to add", not written by the app on its own). One period has at
 * most one live bill, which the database holds, so adding twice adds once.
 */

export const BILL_CYCLE_LABELS: Record<BillCycle, string> = {
  weekly: 'Weekly',
  fortnightly: 'Every two weeks',
  monthly: 'Monthly',
  quarterly: 'Every three months',
  yearly: 'Yearly',
};

/** The reason recorded on the periods passed over while a schedule was paused. */
export const PAUSED_REASON = 'Paused';

/** How far a catch-up looks, so a schedule started long ago cannot run away. */
const MAX_PERIODS = 1000;

function utc(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y!, m! - 1, d!);
}

function iso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDaysTo(date: string, days: number): string {
  return iso(utc(date) + days * 86_400_000);
}

/** The same day `months` later, or that month's last day when it has no such day. */
function addMonthsTo(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const first = new Date(Date.UTC(y!, m! - 1 + months, 1));
  const lastDay = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
  ).getUTCDate();
  first.setUTCDate(Math.min(d!, lastDay));
  return iso(first.getTime());
}

/**
 * The n-th period of a schedule, counted from 0. Months are counted from the
 * first date, as the database counts them (bill_schedule_period), so the
 * 31st falls on the 28th in February and on the 31st again in March.
 */
export function periodDate(firstDate: string, cycle: BillCycle, n: number): string {
  switch (cycle) {
    case 'weekly':
      return addDaysTo(firstDate, 7 * n);
    case 'fortnightly':
      return addDaysTo(firstDate, 14 * n);
    case 'monthly':
      return addMonthsTo(firstDate, n);
    case 'quarterly':
      return addMonthsTo(firstDate, 3 * n);
    case 'yearly':
      return addMonthsTo(firstDate, 12 * n);
  }
}

/** What the due list needs to know about a schedule's timing. */
export interface ScheduleTiming {
  readonly firstDate: string;
  readonly cycle: BillCycle;
  readonly endsOn: string | null;
  readonly dueDays: number;
  readonly paidAutomatically: boolean;
  readonly pausedOn: string | null;
}

/**
 * When a period is due to be added. Most come due on their date. One paid
 * automatically comes due on the day the money is taken, because adding it
 * records that payment.
 */
export function listedFrom(timing: ScheduleTiming, period: string): string {
  return timing.paidAutomatically ? addDaysTo(period, timing.dueDays) : period;
}

/**
 * The periods of a schedule due to be added by `today`, oldest first: on or
 * after its first date, not after its end, not added or skipped (`taken`),
 * and not from the day it was paused.
 */
export function periodsDue(
  timing: ScheduleTiming,
  today: string,
  taken: ReadonlySet<string>,
): string[] {
  const due: string[] = [];
  for (let n = 0; n < MAX_PERIODS; n += 1) {
    const period = periodDate(timing.firstDate, timing.cycle, n);
    if (timing.endsOn !== null && period > timing.endsOn) break;
    if (listedFrom(timing, period) > today) break;
    if (timing.pausedOn !== null && period >= timing.pausedOn) break;
    if (!taken.has(period)) due.push(period);
  }
  return due;
}

/**
 * The periods from `from` up to but not including `until` that are not yet
 * added or skipped: those passed over while a schedule was paused.
 */
export function periodsBetween(
  timing: ScheduleTiming,
  from: string,
  until: string,
  taken: ReadonlySet<string>,
): string[] {
  const between: string[] = [];
  for (let n = 0; n < MAX_PERIODS; n += 1) {
    const period = periodDate(timing.firstDate, timing.cycle, n);
    if (period >= until || (timing.endsOn !== null && period > timing.endsOn)) break;
    if (period >= from && !taken.has(period)) between.push(period);
  }
  return between;
}

/**
 * The next period still to come, after those due by `today`; null once the
 * schedule has ended.
 */
export function nextPeriod(
  timing: ScheduleTiming,
  today: string,
  taken: ReadonlySet<string>,
): string | null {
  for (let n = 0; n < MAX_PERIODS; n += 1) {
    const period = periodDate(timing.firstDate, timing.cycle, n);
    if (timing.endsOn !== null && period > timing.endsOn) return null;
    if (listedFrom(timing, period) > today && !taken.has(period)) return period;
  }
  return null;
}

export interface BillSchedule extends ScheduleTiming {
  readonly id: number;
  readonly shopId: number;
  readonly payeeId: number;
  readonly payee: string;
  readonly categoryId: number;
  readonly category: string;
  readonly amountCents: number | null;
  readonly notes: string | null;
  readonly version: number;
  /** Periods added (with a live bill) or skipped. */
  readonly taken: ReadonlySet<string>;
  /** The periods skipped and not taken back, oldest first, with why. */
  readonly skipped: readonly SkippedPeriod[];
  /** Whether any period was ever added or skipped: then its timing is fixed. */
  readonly used: boolean;
}

export interface SkippedPeriod {
  readonly periodDate: string;
  readonly reason: string;
}

export interface DueBill {
  readonly scheduleId: number;
  readonly payee: string;
  readonly category: string;
  readonly periodDate: string;
  readonly dueDate: string;
  readonly amountCents: number | null;
  readonly paidAutomatically: boolean;
}

const SCHEDULE_SELECT = `
  SELECT s.id::int AS id, s.shop_id::int AS "shopId", s.payee_id::int AS "payeeId",
         p.name AS payee, s.category_id::int AS "categoryId", c.name AS category,
         s.cycle, s.first_date::text AS "firstDate", s.ends_on::text AS "endsOn",
         s.due_days AS "dueDays", s.amount_cents::text AS "amountCents",
         s.paid_automatically AS "paidAutomatically", s.paused_on::text AS "pausedOn",
         s.notes, s.version,
         coalesce((SELECT array_agg(b.period_date::text) FROM supplier_bills b
                    WHERE b.schedule_id = s.id AND b.voided_at IS NULL), '{}') AS added,
         coalesce((SELECT json_agg(json_build_object('periodDate', k.period_date::text,
                                                     'reason', k.reason)
                                   ORDER BY k.period_date)
                     FROM bill_schedule_skips k
                    WHERE k.schedule_id = s.id AND k.voided_at IS NULL), '[]') AS skipped,
         EXISTS (SELECT 1 FROM supplier_bills b WHERE b.schedule_id = s.id)
           OR EXISTS (SELECT 1 FROM bill_schedule_skips k WHERE k.schedule_id = s.id)
           AS "everAdded"
    FROM bill_schedules s
    JOIN payees p ON p.id = s.payee_id
    JOIN expense_categories c ON c.id = s.category_id`;

interface ScheduleRow {
  id: number;
  shopId: number;
  payeeId: number;
  payee: string;
  categoryId: number;
  category: string;
  cycle: BillCycle;
  firstDate: string;
  endsOn: string | null;
  dueDays: number;
  amountCents: string | null;
  paidAutomatically: boolean;
  pausedOn: string | null;
  notes: string | null;
  version: number;
  added: string[];
  skipped: SkippedPeriod[];
  /** Any period ever added or skipped, voided or not. */
  everAdded: boolean;
}

function toSchedule(row: ScheduleRow): BillSchedule {
  const { added, skipped, everAdded, amountCents, ...rest } = row;
  return {
    ...rest,
    amountCents: amountCents === null ? null : Number(amountCents),
    taken: new Set([...added, ...skipped.map((skip) => skip.periodDate)]),
    skipped,
    used: everAdded,
  };
}

/** A shop's repeating bills, by who they are from. */
export async function listBillSchedules(shopId: number): Promise<BillSchedule[]> {
  const { rows } = await getPool().query<ScheduleRow>(
    `${SCHEDULE_SELECT} WHERE s.shop_id = $1 ORDER BY lower(p.name), s.id`,
    [shopId],
  );
  return rows.map(toSchedule);
}

/** One repeating bill of a shop. */
export async function getBillSchedule(shopId: number, id: number): Promise<BillSchedule | null> {
  const { rows } = await getPool().query<ScheduleRow>(
    `${SCHEDULE_SELECT} WHERE s.id = $1 AND s.shop_id = $2`,
    [id, shopId],
  );
  return rows[0] ? toSchedule(rows[0]) : null;
}

/** Every period due to be added in a shop by `today`, oldest first. */
export function dueBills(schedules: readonly BillSchedule[], today: string): DueBill[] {
  const due: DueBill[] = [];
  for (const schedule of schedules) {
    for (const period of periodsDue(schedule, today, schedule.taken)) {
      due.push({
        scheduleId: schedule.id,
        payee: schedule.payee,
        category: schedule.category,
        periodDate: period,
        dueDate: addDaysTo(period, schedule.dueDays),
        amountCents: schedule.amountCents,
        paidAutomatically: schedule.paidAutomatically,
      });
    }
  }
  return due.sort(
    (a, b) =>
      a.periodDate.localeCompare(b.periodDate) ||
      a.payee.localeCompare(b.payee) ||
      a.scheduleId - b.scheduleId,
  );
}

/** Sets up a repeating bill. An administrator or the owner (SC072). */
export async function createBillSchedule(
  principal: Principal,
  shopId: number,
  input: BillScheduleInput,
): Promise<number> {
  require_(principal, 'bills:schedule');
  return withActor(principal, async (client) => {
    try {
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO bill_schedules
           (shop_id, payee_id, category_id, cycle, first_date, ends_on, due_days, amount_cents,
            paid_automatically, notes, created_by, updated_by, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11, $12)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
         RETURNING id::int`,
        [
          shopId,
          input.payeeId,
          input.categoryId,
          input.cycle,
          input.firstDate,
          input.endsOn,
          input.dueDays,
          input.amountCents,
          input.paidAutomatically,
          input.notes,
          principal.id,
          input.idempotencyKey,
        ],
      );
      if (rows[0]) return rows[0].id;
      const existing = await client.query<{ id: number }>(
        'SELECT id::int FROM bill_schedules WHERE idempotency_key = $1 AND shop_id = $2',
        [input.idempotencyKey, shopId],
      );
      if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('repeating bill');
      return existing.rows[0].id;
    } catch (error) {
      if (error instanceof EntryNotFoundAfterRetryError) throw error;
      translateDatabaseError(error, input.firstDate);
    }
  });
}

async function assertInShop(client: PoolClient, id: number, shopId: number): Promise<void> {
  const { rows } = await client.query<{ shopId: number }>(
    'SELECT shop_id::int AS "shopId" FROM bill_schedules WHERE id = $1',
    [id],
  );
  if (!rows[0] || rows[0].shopId !== shopId) throw new EntryInAnotherShopError();
}

/**
 * Changes a repeating bill. Bills already added keep what they were added
 * with; its cycle and first date change only while no period has been added
 * or skipped (SC072).
 */
export async function updateBillSchedule(
  principal: Principal,
  shopId: number,
  id: number,
  expectedVersion: number,
  input: Omit<BillScheduleInput, 'idempotencyKey'>,
): Promise<void> {
  require_(principal, 'bills:schedule');
  return withActor(principal, async (client) => {
    try {
      await assertInShop(client, id, shopId);
      const { rowCount } = await client.query(
        `UPDATE bill_schedules
            SET payee_id = $4, category_id = $5, cycle = $6, first_date = $7, ends_on = $8,
                due_days = $9, amount_cents = $10, paid_automatically = $11, notes = $12,
                updated_by = $13, updated_at = now()
          WHERE id = $1 AND version = $2 AND shop_id = $3`,
        [
          id,
          expectedVersion,
          shopId,
          input.payeeId,
          input.categoryId,
          input.cycle,
          input.firstDate,
          input.endsOn,
          input.dueDays,
          input.amountCents,
          input.paidAutomatically,
          input.notes,
          principal.id,
        ],
      );
      if (rowCount === 0) throw new ConcurrentEditError();
    } catch (error) {
      if (error instanceof ConcurrentEditError || error instanceof EntryInAnotherShopError) {
        throw error;
      }
      translateDatabaseError(error, input.firstDate);
    }
  });
}

/** Pauses a repeating bill from `today`: its periods from then are not listed. */
export async function pauseBillSchedule(
  principal: Principal,
  shopId: number,
  id: number,
  expectedVersion: number,
  today: string,
): Promise<void> {
  require_(principal, 'bills:schedule');
  return withActor(principal, async (client) => {
    try {
      await assertInShop(client, id, shopId);
      const { rowCount } = await client.query(
        `UPDATE bill_schedules SET paused_on = $4, updated_by = $5, updated_at = now()
          WHERE id = $1 AND version = $2 AND shop_id = $3 AND paused_on IS NULL`,
        [id, expectedVersion, shopId, today, principal.id],
      );
      if (rowCount === 0) throw new ConcurrentEditError();
    } catch (error) {
      if (error instanceof ConcurrentEditError || error instanceof EntryInAnotherShopError) {
        throw error;
      }
      translateDatabaseError(error, today);
    }
  });
}

/**
 * Resumes a paused repeating bill. The periods that fell while it was paused
 * are skipped, with "Paused" as the reason, so they are not listed as due;
 * those from `today` on come due as usual. Returns how many were skipped.
 */
export async function resumeBillSchedule(
  principal: Principal,
  shopId: number,
  id: number,
  expectedVersion: number,
  today: string,
): Promise<number> {
  require_(principal, 'bills:schedule');
  return withActor(
    principal,
    async (client) => {
      try {
        await assertInShop(client, id, shopId);
        const { rows } = await client.query<ScheduleRow>(
          `${SCHEDULE_SELECT}
            WHERE s.id = $1 AND s.version = $2 AND s.paused_on IS NOT NULL
            FOR NO KEY UPDATE OF s`,
          [id, expectedVersion],
        );
        if (!rows[0]) throw new ConcurrentEditError();
        const schedule = toSchedule(rows[0]);
        const passed = periodsBetween(schedule, schedule.pausedOn!, today, schedule.taken);
        for (const period of passed) {
          await client.query(
            `INSERT INTO bill_schedule_skips (schedule_id, period_date, reason, created_by)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (schedule_id, period_date) WHERE voided_at IS NULL DO NOTHING`,
            [id, period, PAUSED_REASON, principal.id],
          );
        }
        await client.query(
          `UPDATE bill_schedules SET paused_on = NULL, updated_by = $2, updated_at = now()
            WHERE id = $1`,
          [id, principal.id],
        );
        return passed.length;
      } catch (error) {
        if (error instanceof ConcurrentEditError || error instanceof EntryInAnotherShopError) {
          throw error;
        }
        translateDatabaseError(error, today);
      }
    },
    { reason: 'Resumed' },
  );
}

/** A period already has a live bill: someone added it first. */
export class PeriodAlreadyAddedError extends Error {
  constructor() {
    super('That bill has already been added. Reload the page to see what is still due.');
    this.name = 'PeriodAlreadyAddedError';
  }
}

interface PeriodBill {
  scheduleId: number;
  periodDate: string;
  dueDate: string;
  amountCents: number;
  reference: string | null;
  idempotencyKey: string | null;
}

/**
 * Inserts one period's bill and, for a schedule paid automatically, its
 * payment on the day it was due. Returns the bill's id, or null when the
 * period already had one and `quietly` was asked for.
 */
async function insertPeriodBill(
  client: PoolClient,
  principal: Principal,
  shopId: number,
  bill: PeriodBill,
  quietly: boolean,
): Promise<number | null> {
  const { rows: found } = await client.query<{
    shopId: number;
    payeeId: number;
    categoryId: number;
    dueDays: number;
    paidAutomatically: boolean;
    amountCents: string | null;
  }>(
    `SELECT shop_id::int AS "shopId", payee_id::int AS "payeeId",
            category_id::int AS "categoryId", due_days AS "dueDays",
            paid_automatically AS "paidAutomatically", amount_cents::text AS "amountCents"
       FROM bill_schedules WHERE id = $1`,
    [bill.scheduleId],
  );
  const schedule = found[0];
  if (!schedule || schedule.shopId !== shopId) throw new EntryInAnotherShopError();

  // Paid automatically: the usual amount, due and paid on the usual day,
  // since that is what the bank or card took.
  const automatic = schedule.paidAutomatically;
  const dueDate = automatic ? addDaysTo(bill.periodDate, schedule.dueDays) : bill.dueDate;
  const amountCents =
    automatic && schedule.amountCents !== null ? Number(schedule.amountCents) : bill.amountCents;

  const idempotency = bill.idempotencyKey
    ? 'ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING'
    : `ON CONFLICT (schedule_id, period_date)
         WHERE schedule_id IS NOT NULL AND voided_at IS NULL DO NOTHING`;
  let id: number | undefined;
  try {
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO supplier_bills
         (shop_id, business_date, due_date, payee_id, category_id, reference, amount_cents,
          schedule_id, period_date, created_by, updated_by, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $2, $9, $9, $10)
       ${idempotency}
       RETURNING id::int`,
      [
        shopId,
        bill.periodDate,
        dueDate,
        schedule.payeeId,
        schedule.categoryId,
        bill.reference,
        amountCents,
        bill.scheduleId,
        principal.id,
        bill.idempotencyKey,
      ],
    );
    id = rows[0]?.id;
  } catch (error) {
    const pg = error as { code?: string; constraint?: string };
    if (pg.code === '23505' && pg.constraint === 'supplier_bills_period_uq') {
      throw new PeriodAlreadyAddedError();
    }
    throw error;
  }

  if (id === undefined) {
    if (!bill.idempotencyKey) {
      if (quietly) return null;
      throw new PeriodAlreadyAddedError();
    }
    // A retry of the same submission: the bill it made, and its payment.
    const existing = await client.query<{ id: number }>(
      'SELECT id::int FROM supplier_bills WHERE idempotency_key = $1 AND shop_id = $2',
      [bill.idempotencyKey, shopId],
    );
    if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('bill');
    return existing.rows[0].id;
  }

  if (automatic) {
    await client.query(
      `INSERT INTO expenses
         (shop_id, business_date, amount_cents, category_id, payee_id, bill_id, notes,
          created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
      [
        shopId,
        dueDate,
        amountCents,
        schedule.categoryId,
        schedule.payeeId,
        id,
        'Paid automatically',
        principal.id,
      ],
    );
  }
  return id;
}

/**
 * Adds one period of a repeating bill as a bill. Anyone who records bills
 * may. A period already added is refused, so two people adding it at once
 * add it once.
 */
export async function addScheduledBill(
  principal: Principal,
  shopId: number,
  input: ScheduledBillInput,
): Promise<number> {
  require_(principal, 'revenue:write');
  return withActor(principal, async (client) => {
    try {
      return (await insertPeriodBill(client, principal, shopId, input, false))!;
    } catch (error) {
      if (
        error instanceof EntryNotFoundAfterRetryError ||
        error instanceof EntryInAnotherShopError ||
        error instanceof PeriodAlreadyAddedError
      ) {
        throw error;
      }
      translateDatabaseError(error, input.periodDate);
    }
  });
}

export interface AddAllResult {
  readonly added: number;
  /** Periods that could not be added, each with why. */
  readonly refused: readonly { readonly label: string; readonly message: string }[];
}

/**
 * Adds every period due by `today` whose amount is known (those that vary
 * are typed one at a time). Each is its own transaction, so one in a closed
 * period does not stop the rest; one someone else added meanwhile is passed
 * over.
 */
export async function addAllDueBills(
  principal: Principal,
  shopId: number,
  today: string,
): Promise<AddAllResult> {
  require_(principal, 'revenue:write');
  const due = dueBills(await listBillSchedules(shopId), today).filter(
    (bill) => bill.amountCents !== null,
  );
  let added = 0;
  const refused: { label: string; message: string }[] = [];
  for (const bill of due) {
    try {
      const id = await withActor(principal, async (client) => {
        try {
          return await insertPeriodBill(
            client,
            principal,
            shopId,
            {
              scheduleId: bill.scheduleId,
              periodDate: bill.periodDate,
              dueDate: bill.dueDate,
              amountCents: bill.amountCents!,
              reference: null,
              idempotencyKey: null,
            },
            true,
          );
        } catch (error) {
          if (error instanceof EntryInAnotherShopError) throw error;
          translateDatabaseError(error, bill.periodDate);
        }
      });
      if (id !== null) added += 1;
    } catch (error) {
      if (
        error instanceof ClosedPeriodError ||
        error instanceof LedgerRefusalError ||
        error instanceof PeriodAlreadyAddedError
      ) {
        refused.push({ label: `${bill.payee}, ${bill.periodDate}`, message: error.message });
      } else {
        throw error;
      }
    }
  }
  return { added, refused };
}

/** Passes over one period of a repeating bill, with why. Anyone who records bills. */
export async function skipBillPeriod(
  principal: Principal,
  shopId: number,
  input: SkipPeriodInput,
): Promise<void> {
  require_(principal, 'revenue:write');
  return withActor(
    principal,
    async (client) => {
      try {
        await assertInShop(client, input.scheduleId, shopId);
        await client.query(
          `INSERT INTO bill_schedule_skips (schedule_id, period_date, reason, created_by)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (schedule_id, period_date) WHERE voided_at IS NULL DO NOTHING`,
          [input.scheduleId, input.periodDate, input.reason, principal.id],
        );
      } catch (error) {
        if (error instanceof EntryInAnotherShopError) throw error;
        translateDatabaseError(error, input.periodDate);
      }
    },
    { reason: input.reason },
  );
}

/**
 * Takes back a skipped period (migration 0041): the skip is voided with why,
 * and the period is listed as due again. An administrator or the owner, like
 * any void (SC084).
 */
export async function voidBillSkip(
  principal: Principal,
  shopId: number,
  input: SkipPeriodInput,
): Promise<void> {
  const why = voidReason(principal, input.reason);
  return withActor(
    principal,
    async (client) => {
      try {
        await assertInShop(client, input.scheduleId, shopId);
        const { rowCount } = await client.query(
          `UPDATE bill_schedule_skips
              SET voided_at = now(), voided_by = $3, void_reason = $4
            WHERE schedule_id = $1 AND period_date = $2 AND voided_at IS NULL`,
          [input.scheduleId, input.periodDate, principal.id, why],
        );
        if (rowCount === 0) throw new ConcurrentEditError();
      } catch (error) {
        if (error instanceof ConcurrentEditError || error instanceof EntryInAnotherShopError) {
          throw error;
        }
        translateDatabaseError(error, input.periodDate);
      }
    },
    { reason: why },
  );
}

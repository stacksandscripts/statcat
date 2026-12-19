import { beforeEach, describe, expect, it, vi } from 'vitest';
import { form, KEY, request, reset, signIn } from './harness';

vi.mock('next/cache', () => import('./harness'));
vi.mock('next/navigation', () => import('./harness'));
vi.mock('@/lib/auth/current', () => import('./harness'));
vi.mock('@/lib/shops/current', () => import('./harness'));
vi.mock('@/lib/reporting/today', () => ({ businessToday: () => '2090-06-15' }));
vi.mock('@/lib/revenue/bill-schedules', async (original) => ({
  ...(await original<typeof import('@/lib/revenue/bill-schedules')>()),
  createBillSchedule: vi.fn(),
  updateBillSchedule: vi.fn(),
  pauseBillSchedule: vi.fn(),
  resumeBillSchedule: vi.fn(),
  addScheduledBill: vi.fn(),
  addAllDueBills: vi.fn(),
  skipBillPeriod: vi.fn(),
}));

const schedules = await import('@/lib/revenue/bill-schedules');
const errors = await import('@/lib/revenue/errors');
const actions = await import('@/app/bills/schedule-actions');

/**
 * Repeating bills' server actions (app/bills/schedule-actions.ts): setting one
 * up and changing it are an administrator's or the owner's; adding or
 * skipping a period that has come due is anyone's who records bills.
 */

const PRIOR = {};

beforeEach(() => {
  reset();
  vi.clearAllMocks();
});

const schedule = (extra: Record<string, string> = {}) =>
  form({
    categoryId: '3',
    payeeId: '7',
    cycle: 'monthly',
    firstDate: '2090-07-01',
    endsOn: '',
    dueDays: '10',
    amount: '1,200.00',
    notes: '',
    idempotencyKey: KEY,
    ...extra,
  });

describe('saveBillSchedule', () => {
  it('is for an administrator or the owner, not a member', async () => {
    signIn('member');
    expect((await actions.saveBillSchedule(PRIOR, schedule())).error).toBe(
      'Only an administrator or the owner can set up or change repeating bills.',
    );
    expect(schedules.createBillSchedule).not.toHaveBeenCalled();
  });

  it('sets one up in the current shop', async () => {
    const admin = signIn('admin');
    expect(await actions.saveBillSchedule(PRIOR, schedule())).toEqual({ ok: true });
    expect(schedules.createBillSchedule).toHaveBeenCalledWith(admin, 1, {
      categoryId: 3,
      payeeId: 7,
      cycle: 'monthly',
      firstDate: '2090-07-01',
      endsOn: null,
      dueDays: 10,
      amountCents: 120_000,
      paidAutomatically: false,
      notes: null,
      idempotencyKey: KEY,
    });
    expect(request.revalidated).toEqual(['/']);
  });

  it('takes no amount when it varies, and needs one otherwise', async () => {
    const owner = signIn('owner');
    await actions.saveBillSchedule(PRIOR, schedule({ amount: '', amountVaries: 'on' }));
    expect(vi.mocked(schedules.createBillSchedule).mock.calls[0]![2].amountCents).toBeNull();
    expect(vi.mocked(schedules.createBillSchedule).mock.calls[0]![0]).toBe(owner);
    const missing = await actions.saveBillSchedule(PRIOR, schedule({ amount: '' }));
    expect(missing.fieldErrors?.amountCents).toBe(
      'Enter the usual amount, or tick that it varies.',
    );
  });

  it('refuses one paid automatically whose amount varies, and an end before it starts', async () => {
    signIn('admin');
    const automatic = await actions.saveBillSchedule(
      PRIOR,
      schedule({ amount: '', amountVaries: 'on', paidAutomatically: 'on' }),
    );
    expect(automatic.fieldErrors?.paidAutomatically).toBe(
      'A bill paid automatically needs a fixed amount.',
    );
    const early = await actions.saveBillSchedule(PRIOR, schedule({ endsOn: '2090-06-30' }));
    expect(early.fieldErrors?.endsOn).toBe('It ends on or after its first bill.');
    expect(
      (await actions.saveBillSchedule(PRIOR, schedule({ cycle: 'daily' }))).fieldErrors,
    ).toHaveProperty('cycle');
    expect(schedules.createBillSchedule).not.toHaveBeenCalled();
  });

  it('refuses the other shop, and says why the database refused', async () => {
    signIn('admin');
    const other = form({ categoryId: '3' }, '2');
    expect((await actions.saveBillSchedule(PRIOR, other)).error).toMatch(/South/);
    vi.mocked(schedules.createBillSchedule).mockRejectedValueOnce(
      new errors.LedgerRefusalError('schedule_admin'),
    );
    expect((await actions.saveBillSchedule(PRIOR, schedule())).error).toMatch(
      /^Only an administrator or the owner can set up or change a repeating bill/,
    );
  });
});

describe('updateBillScheduleAction and pauseBillScheduleAction', () => {
  it('changes a schedule at the version it was opened at', async () => {
    const admin = signIn('admin');
    const data = schedule({ id: '4', version: '2' });
    expect(await actions.updateBillScheduleAction(PRIOR, data)).toEqual({ ok: true });
    expect(schedules.updateBillSchedule).toHaveBeenCalledWith(
      admin,
      1,
      4,
      2,
      expect.objectContaining({ amountCents: 120_000, cycle: 'monthly' }),
    );
    vi.mocked(schedules.updateBillSchedule).mockRejectedValueOnce(new errors.ConcurrentEditError());
    expect((await actions.updateBillScheduleAction(PRIOR, data)).error).toMatch(/Someone else/);
  });

  it('pauses from today, resumes, and is not a member’s', async () => {
    signIn('member');
    const pause = form({ id: '4', version: '2' });
    expect((await actions.pauseBillScheduleAction(PRIOR, pause)).error).toMatch(/administrator/);
    const admin = signIn('admin');
    await actions.pauseBillScheduleAction(PRIOR, pause);
    expect(schedules.pauseBillSchedule).toHaveBeenCalledWith(admin, 1, 4, 2, '2090-06-15');
    await actions.pauseBillScheduleAction(PRIOR, form({ id: '4', version: '3', resume: 'true' }));
    expect(schedules.resumeBillSchedule).toHaveBeenCalledWith(admin, 1, 4, 3, '2090-06-15');
  });
});

describe('adding and skipping a period that has come due', () => {
  it('adds one for anyone who records bills', async () => {
    const member = signIn('member');
    const data = form({
      scheduleId: '4',
      periodDate: '2090-06-01',
      dueDate: '2090-06-11',
      amount: '87.40',
      reference: '',
      idempotencyKey: KEY,
    });
    expect(await actions.addScheduledBillAction(PRIOR, data)).toEqual({ ok: true });
    expect(schedules.addScheduledBill).toHaveBeenCalledWith(member, 1, {
      scheduleId: 4,
      periodDate: '2090-06-01',
      dueDate: '2090-06-11',
      amountCents: 8_740,
      reference: null,
      idempotencyKey: KEY,
    });
    vi.mocked(schedules.addScheduledBill).mockRejectedValueOnce(
      new schedules.PeriodAlreadyAddedError(),
    );
    expect((await actions.addScheduledBillAction(PRIOR, data)).error).toMatch(/already been added/);
  });

  it('adds every known one, and says which could not be', async () => {
    const member = signIn('member');
    vi.mocked(schedules.addAllDueBills).mockResolvedValueOnce({ added: 3, refused: [] });
    expect(await actions.addAllDueBillsAction(PRIOR, form({}))).toEqual({ ok: true });
    expect(schedules.addAllDueBills).toHaveBeenCalledWith(member, 1, '2090-06-15');
    vi.mocked(schedules.addAllDueBills).mockResolvedValueOnce({
      added: 1,
      refused: [{ label: 'Invented Landlord, 2090-01-01', message: 'Closed.' }],
    });
    expect((await actions.addAllDueBillsAction(PRIOR, form({}))).error).toBe(
      '1 added; these were not. Invented Landlord, 2090-01-01: Closed.',
    );
  });

  it('skips one with a reason, and asks for one', async () => {
    const member = signIn('member');
    const skip = (reason: string) => form({ scheduleId: '4', periodDate: '2090-06-01', reason });
    expect((await actions.skipBillPeriodAction(PRIOR, skip('  '))).fieldErrors?.reason).toBe(
      'Say why it is skipped.',
    );
    expect(await actions.skipBillPeriodAction(PRIOR, skip(' Rent waived '))).toEqual({ ok: true });
    expect(schedules.skipBillPeriod).toHaveBeenCalledWith(member, 1, {
      scheduleId: 4,
      periodDate: '2090-06-01',
      reason: 'Rent waived',
    });
  });

  it('is refused to a signed-out visitor', async () => {
    expect((await actions.addAllDueBillsAction(PRIOR, form({}))).error).toMatch(
      /^You are signed out, so nothing was saved/,
    );
    expect(schedules.addAllDueBills).not.toHaveBeenCalled();
  });
});

import { requireCapability } from '@/lib/auth/current';
import { listClaudeCalls, summariseClaudeCalls, type ClaudeCall } from '@/lib/claude/calls';
import { draftPath, listDrafts, type Draft } from '@/lib/claude/drafts';
import { KIND_NAME } from '@/lib/corrections/kinds';
import Link from 'next/link';
import { listClaudeKeys, type ClaudeKeyRow } from '@/lib/claude/keys';
import { claudeAddress } from '@/lib/claude/surface';
import type { ClaudeTool } from '@/lib/claude/tools';
import { getPool } from '@/lib/db/client';
import { formatDay, formatDayOf, formatTime } from '@/lib/reporting/days';
import { getBusinessSettings } from '@/lib/settings/business';
import { listShops, tradingShops } from '@/lib/shops/shops';
import { AppShell } from '@/components/app-shell';
import { DataTable, type Column, type Row } from '@/components/data-table';
import { Stat } from '@/components/stat';
import { SCOPE_CHOICES } from '@/lib/claude/scope-choices';
import { MakeKeyForm, RevokeKeyForm } from './ai-forms';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'AI access' };

const KEY_COLUMNS: Column[] = [
  { key: 'key', header: 'Key', lead: true },
  { key: 'reads', header: 'Reads', slip: 'meta', fold: true },
  { key: 'shops', header: 'Shops', slip: 'meta', fold: true },
  { key: 'expires', header: 'Expires', slip: 'meta', fold: true },
  { key: 'used', header: 'Last used', slip: 'meta' },
  { key: 'status', header: 'Status', slip: 'figure' },
  { key: 'revoke', header: '', slip: 'actions', fold: true },
];

const CALL_COLUMNS: Column[] = [
  { key: 'when', header: 'When', lead: true },
  { key: 'key', header: 'Key', slip: 'meta' },
  { key: 'asked', header: 'Asked', slip: 'meta' },
  { key: 'shop', header: 'Shop', slip: 'meta' },
  { key: 'rows', header: 'Rows', numeric: true, slip: 'meta' },
  { key: 'outcome', header: 'Outcome', slip: 'figure' },
];

/** The tools' names as a person would say them. */
const TOOL_NAMES: Record<ClaudeTool, string> = {
  overview: 'Overview',
  report_summary: 'Report summary',
  day_detail: 'One day',
  expenses: 'Expenses',
  profit_and_loss: 'Profit and loss',
  search: 'Search',
  corrections_log: 'Corrections log',
  stock_levels: 'Stock levels',
  stock_movements: 'Stock movements',
  money_owed: 'Money owed',
  pay_summary: 'Pay summary',
  bank_balances: 'Bank balances',
  expense_choices: 'Expense choices',
  draft_expense: 'Draft an expense',
  draft_correction: 'Draft a correction',
  draft_void: 'Draft a void',
  drafts: 'Its drafts',
};

const DRAFT_COLUMNS: Column[] = [
  { key: 'when', header: 'Proposed', lead: true },
  { key: 'key', header: 'Key', slip: 'meta' },
  { key: 'what', header: 'What', slip: 'meta' },
  { key: 'shop', header: 'Shop', slip: 'meta' },
  { key: 'state', header: 'Status', slip: 'figure' },
  { key: 'open', header: '', slip: 'actions', opens: true },
];

const DRAFT_STATE: Record<Draft['state'], { text: string; badge: string }> = {
  open: { text: 'Waiting', badge: 'badge is-warn' },
  confirmed: { text: 'Confirmed', badge: 'badge is-good' },
  discarded: { text: 'Discarded', badge: 'badge' },
  expired: { text: 'Expired', badge: 'badge' },
};

function draftWhat(draft: Draft): string {
  if (draft.kind === 'expense') return 'A new expense';
  const what = draft.entryKind ? KIND_NAME[draft.entryKind] : 'entry';
  return draft.kind === 'correct' ? `Correct the ${what}` : `Void the ${what}`;
}

const OUTCOME: Record<NonNullable<ClaudeCall['outcome']>, { text: string; badge: string }> = {
  ok: { text: 'Answered', badge: 'badge is-good' },
  refused: { text: 'Refused', badge: 'badge is-warn' },
  error: { text: 'Failed', badge: 'badge is-critical' },
  limited: { text: 'Too many calls', badge: 'badge is-warn' },
};

const STATUS: Record<ClaudeKeyRow['status'], { text: string; badge: string }> = {
  active: { text: 'In force', badge: 'badge is-good' },
  expired: { text: 'Expired', badge: 'badge' },
  revoked: { text: 'Revoked', badge: 'badge is-critical' },
};

function scopeNames(row: ClaudeKeyRow): string {
  return SCOPE_CHOICES.filter((choice) => row.scopes.includes(choice.scope))
    .map((choice) => choice.name)
    .join(', ');
}

/** "19:41": the headline keeps to the time, with the day under it. */
function clockTime(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
}

/** "Sun 25 Oct 2026 – Mon 26 Oct 2026", or the one day, or nothing. */
function range(call: ClaudeCall): string | null {
  if (!call.from && !call.to) return null;
  if (call.from && call.to && call.from !== call.to) {
    return `${formatDay(call.from)} – ${formatDay(call.to)}`;
  }
  return formatDay((call.from ?? call.to)!);
}

/**
 * AI access: the keys an AI assistant (Claude Code, Codex, Claude Desktop) uses to read the
 * books from a computer in the business's tailnet, and what it has asked.
 * Named for neither: the service speaks MCP, an open standard, so the owner
 * may use either. The code underneath keeps the name it was built with
 * (lib/claude, claude_keys).
 *
 * The owner's alone (claude:manage). The service itself runs on its own port
 * (docs/RUNBOOK.md, "AI access"); this page only makes and revokes keys
 * and reads the call log, so it works whether the service is on or not.
 */
export default async function AiAccessPage() {
  const user = await requireCapability('claude:manage', '/ai');
  const business = await getBusinessSettings();
  const pool = getPool();
  const [keys, calls, summary, shops, drafts] = await Promise.all([
    listClaudeKeys(pool),
    listClaudeCalls(pool),
    summariseClaudeCalls(pool),
    listShops(),
    listDrafts(pool),
  ]);
  const inForce = keys.filter((key) => key.status === 'active');
  const address = claudeAddress();
  const choosable = tradingShops(shops).map((shop) => ({
    id: shop.id,
    name: shop.name,
    retired: false,
  }));
  const zone = business.timezone;

  const keyRows: Row[] = keys.map((key) => {
    const used = summary.lastUsed.get(key.id);
    return {
      key: String(key.id),
      foldLabel: key.label,
      cells: {
        key: (
          <>
            <span className="cell-main">{key.label}</span>
            <span className="cell-sub nowrap">
              <code>…{key.hint}</code> · made {formatDayOf(key.createdAt, zone)}
            </span>
            {key.revokeReason ? <span className="cell-sub">{key.revokeReason}</span> : null}
          </>
        ),
        reads: scopeNames(key),
        // Each name stays whole; a list of them breaks between names.
        shops: key.allShops ? (
          <span className="nowrap">Every shop</span>
        ) : (
          key.shopNames.map((name, index) => (
            <span key={name}>
              <span className="nowrap">{name}</span>
              {index < key.shopNames.length - 1 ? ', ' : null}
            </span>
          ))
        ),
        expires: <span className="nowrap">{formatDayOf(key.expiresAt, zone)}</span>,
        used: used ? (
          <span className="nowrap">{formatTime(used, zone)}</span>
        ) : (
          <span className="muted">Never</span>
        ),
        status: <span className={STATUS[key.status].badge}>{STATUS[key.status].text}</span>,
        revoke:
          key.status === 'active' ? (
            <RevokeKeyForm keyId={key.id} label={key.label} version={key.version} />
          ) : null,
      },
    };
  });

  const callRows: Row[] = calls.map((call) => {
    const outcome = call.outcome ? OUTCOME[call.outcome] : null;
    const when = range(call);
    return {
      key: String(call.id),
      cells: {
        when: <span className="nowrap">{formatTime(call.at, zone)}</span>,
        key: call.keyLabel ?? <span className="muted">—</span>,
        asked: (
          <>
            <span className="cell-main">
              {call.tool ? (TOOL_NAMES[call.tool as ClaudeTool] ?? call.tool) : '—'}
            </span>
            {when ? <span className="cell-sub">{when}</span> : null}
          </>
        ),
        shop: call.shopName ?? <span className="muted">—</span>,
        rows: call.rows === null ? <span className="muted">—</span> : call.rows.toLocaleString(),
        outcome: outcome ? (
          <span className={outcome.badge}>{outcome.text}</span>
        ) : (
          <span className="muted">—</span>
        ),
      },
    };
  });

  const draftRows: Row[] = drafts.map((draft) => ({
    key: String(draft.id),
    cells: {
      when: <span className="nowrap">{formatTime(draft.createdAt, zone)}</span>,
      key: draft.keyLabel,
      what: (
        <>
          <span className="cell-main">{draftWhat(draft)}</span>
          {draft.reason ? <span className="cell-sub">{draft.reason}</span> : null}
        </>
      ),
      shop: draft.shopName,
      state: (
        <>
          <span className={DRAFT_STATE[draft.state].badge}>{DRAFT_STATE[draft.state].text}</span>
          {draft.closedByName ? <span className="cell-sub">{draft.closedByName}</span> : null}
        </>
      ),
      open: (
        <Link href={draftPath(draft.id)} className="button secondary">
          Open
        </Link>
      ),
    },
  }));

  return (
    <AppShell user={user}>
      <main className="page">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">Admin</p>
            <h1>AI access</h1>
            <p>
              Keys that let an AI assistant, such as Claude Code, Claude Desktop or Codex, read the
              books from a computer in your tailnet · only you can see this
            </p>
          </div>
        </div>

        <p className="notice claude-notice" role="note">
          What the assistant reads is sent to whoever runs its model (Anthropic for Claude, OpenAI
          for Codex, and so on), unless the model runs on your own computer, to answer your
          question. It only reads; it cannot change an entry. It works only from a computer in your
          tailnet that whoever installed Statcat has allowed (see “AI access” in the runbook), never
          from Claude or ChatGPT on the web or a phone.
        </p>

        <section className="stats" aria-label="AI access at a glance">
          <Stat label="Keys in force" value={inForce.length.toLocaleString()} lead />
          <Stat label="Calls in the last 7 days" value={summary.lastWeek.toLocaleString()} />
          <Stat
            label="Last call"
            value={summary.lastAt ? clockTime(summary.lastAt, zone) : 'None yet'}
            note={summary.lastAt ? formatDayOf(summary.lastAt, zone) : undefined}
          />
        </section>

        <div className="claude-sections">
          <section className="panel claude-make-panel" aria-labelledby="claude-make">
            <header className="panel-head">
              <div>
                <h2 id="claude-make">Make a key</h2>
                <p className="muted small">
                  One key for each computer, so one can be revoked without the others.
                </p>
              </div>
            </header>
            <div className="panel-body">
              <MakeKeyForm shops={choosable} address={address} />
            </div>
          </section>

          <DataTable
            title="Keys"
            noun="keys"
            caption="Each key with what it reads, its shops, when it expires, when it was last used and whether it is still in force"
            columns={KEY_COLUMNS}
            rows={keyRows}
            empty="No keys yet. Make one above for the computer the assistant will run on."
          />

          <DataTable
            title="Recent calls"
            noun="calls"
            caption="The latest questions the assistant asked, newest first: which key, what it asked for, the shop, how many rows went back and how it ended. No figures are kept."
            columns={CALL_COLUMNS}
            rows={callRows}
            empty="No questions asked yet. Each question an assistant asks with a key is listed here."
          />

          <DataTable
            title="Drafts"
            noun="drafts"
            caption="Changes an assistant proposed with a key that may draft, newest first. Each is saved only once a person confirms it in Statcat."
            columns={DRAFT_COLUMNS}
            rows={draftRows}
            empty="No drafts. A key ticked for drafts can propose expenses, corrections and voids for a person to confirm."
          />
        </div>
      </main>
    </AppShell>
  );
}

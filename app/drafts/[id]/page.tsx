import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { requireCapability } from '@/lib/auth/current';
import { DRAFT_CAPABILITY, getDraft, getDraftFor, type Draft } from '@/lib/claude/drafts';
import { loadCorrectable } from '@/lib/corrections/entries';
import { describeChanges } from '@/lib/corrections/fields';
import { correctionPath, KIND_NAME } from '@/lib/corrections/kinds';
import { formatCents } from '@/lib/money';
import { formatDay, formatTime } from '@/lib/reporting/days';
import { listPayees } from '@/lib/revenue/payees';
import { listExpenseCategories } from '@/lib/revenue/queries';
import { getBusinessSettings } from '@/lib/settings/business';
import { currentShop } from '@/lib/shops/current';
import { ChangeTable } from '../../corrections/[kind]/[id]/correction-flow';
import { ConfirmExpenseDraftForm, DiscardDraftForm } from './draft-forms';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Draft' };

const HEADING: Record<Draft['kind'], string> = {
  expense: 'A drafted expense',
  correct: 'A drafted correction',
  void: 'A drafted void',
};

/**
 * One draft an AI assistant proposed (lib/claude/drafts.ts), where a person
 * signed in decides. Nothing on this page changes the books by itself: a
 * drafted expense is saved by the button below, as the person pressing it,
 * and a correction or void goes on to the usual correction page, with the
 * proposed values filled in, to be checked and confirmed there.
 *
 * Open to whoever may do the thing proposed (recording an expense,
 * correcting, voiding) and works in the draft's shop; to anyone else there is
 * no such page.
 */
export default async function DraftPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: rawId } = await params;
  if (!/^[1-9][0-9]{0,15}$/.test(rawId)) notFound();
  const path = `/drafts/${rawId}`;
  const found = await getDraft(Number(rawId));
  if (!found) notFound();
  const user = await requireCapability(DRAFT_CAPABILITY[found.kind], path);
  // Someone who does not work in the draft's shop is told there is no such
  // draft: even its heading names the shop, the key and who dealt with it.
  if (!(await getDraftFor(user.id, found.id))) notFound();
  const [shop, business] = await Promise.all([currentShop(), getBusinessSettings()]);
  const draft = found;
  const zone = business.timezone;
  const elsewhere = draft.shopId !== shop.id;

  return (
    <AppShell user={user}>
      <main className="page">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">Draft</p>
            <h1>{HEADING[draft.kind]}</h1>
            <p>
              Proposed by an AI assistant with the key {draft.keyLabel},{' '}
              {formatTime(draft.createdAt, zone)} · {draft.shopName}
            </p>
          </div>
        </div>

        <Status draft={draft} zone={zone} />

        {draft.state === 'open' && elsewhere ? (
          <p className="notice" role="status">
            This draft is for {draft.shopName}, and you are working in {shop.name}.{' '}
            <Link href="/shop">Change shop</Link>, then open this draft again.
          </p>
        ) : null}

        {draft.state === 'open' && !elsewhere ? <OpenDraft draft={draft} zone={zone} /> : null}
      </main>
    </AppShell>
  );
}

function Status({ draft, zone }: { draft: Draft; zone: string }) {
  if (draft.state === 'open') {
    return (
      <p className="notice draft-notice" role="note">
        Nothing is saved until you confirm it. Check every figure: the assistant can be wrong. This
        draft waits until {formatTime(draft.expiresAt, zone)}.
      </p>
    );
  }
  const when = draft.closedAt ? formatTime(draft.closedAt, zone) : '';
  const text =
    draft.state === 'confirmed'
      ? `Confirmed by ${draft.closedByName ?? 'someone'}, ${when}. It is saved like any other entry.`
      : draft.state === 'discarded'
        ? `Discarded by ${draft.closedByName ?? 'someone'}, ${when}${draft.closeNote ? `: ${draft.closeNote}` : ''}. Nothing was saved.`
        : 'This draft expired before anyone confirmed it. Nothing was saved. Ask the assistant again if it is still needed.';
  return (
    <p className={draft.state === 'confirmed' ? 'success' : 'notice'} role="status">
      {text}
    </p>
  );
}

async function OpenDraft({ draft, zone }: { draft: Draft; zone: string }) {
  if (draft.kind === 'expense') return <ExpenseDraft draft={draft} />;

  const business = await getBusinessSettings();
  const entry =
    draft.entryKind && draft.entryId
      ? await loadCorrectable(draft.shopId, draft.entryKind, draft.entryId, { seesPay: false })
      : null;
  const stale = !entry || entry.closedBecause !== null || entry.version !== draft.entryVersion;
  const values = draft.proposal as Record<string, string>;
  const changes =
    entry && draft.kind === 'correct'
      ? describeChanges(
          entry.fields,
          // A field the draft leaves out keeps its value.
          (name) =>
            String(values[name] ?? entry.fields.find((field) => field.name === name)?.value ?? ''),
          business,
        )
      : [];

  return (
    <section className="panel" aria-labelledby="draft-what">
      <div className="panel-head">
        <h2 id="draft-what">
          {draft.kind === 'correct'
            ? `Correct the ${draft.entryKind ? KIND_NAME[draft.entryKind] : 'entry'}`
            : `Void the ${draft.entryKind ? KIND_NAME[draft.entryKind] : 'entry'}`}
        </h2>
        {entry ? <span className="muted small">{entry.title}</span> : null}
      </div>
      <div className="panel-body stack">
        {stale ? (
          <p className="notice" role="status">
            {entry?.closedBecause ??
              'The entry has changed since the assistant proposed this, so the draft no longer fits. Discard it and ask again.'}
          </p>
        ) : (
          <>
            {draft.kind === 'correct' ? (
              <ChangeTable changes={changes} />
            ) : (
              <p>{entry!.voidEffect}</p>
            )}
            <p className="review-reason">
              <span className="muted small">The assistant’s reason</span> {draft.reason}
            </p>
            <p className="muted small">
              The next page is the usual correction screen, with this filled in. Change anything
              that is wrong, then check it and confirm it there. Draft expires{' '}
              {formatTime(draft.expiresAt, zone)}.
            </p>
          </>
        )}
        <div className="form-actions draft-actions">
          {stale ? null : (
            <Link
              className="button"
              href={`${correctionPath(draft.entryKind!, draft.entryId!)}?do=${draft.kind}&draft=${draft.id}`}
            >
              {draft.kind === 'correct'
                ? 'Check and confirm the correction'
                : 'Check and confirm the void'}
            </Link>
          )}
          <DiscardDraftForm draftId={draft.id} />
        </div>
      </div>
    </section>
  );
}

async function ExpenseDraft({ draft }: { draft: Draft }) {
  const [business, categories, payees] = await Promise.all([
    getBusinessSettings(),
    listExpenseCategories(),
    listPayees({ active: false }),
  ]);
  const proposal = draft.proposal as {
    businessDate?: string;
    amountCents?: number;
    categoryId?: number;
    payeeId?: number | null;
    notes?: string | null;
  };
  const category = categories.find((each) => each.id === proposal.categoryId);
  const payee = payees.find((each) => each.id === proposal.payeeId);
  const facts: [string, string][] = [
    ['Day', proposal.businessDate ? formatDay(proposal.businessDate) : '—'],
    ['Shop', draft.shopName],
    ['Category', category?.name ?? 'A category that no longer exists'],
    ['Paid to', payee?.name ?? '—'],
    [
      'Amount',
      typeof proposal.amountCents === 'number' ? formatCents(proposal.amountCents, business) : '—',
    ],
    ['Notes', proposal.notes || '—'],
  ];
  return (
    <section className="panel" aria-labelledby="draft-what">
      <div className="panel-head">
        <h2 id="draft-what">The expense</h2>
        <span className="muted small">Saved as you, as if you had entered it on the day.</span>
      </div>
      <div className="panel-body stack">
        <dl className="detail-list draft-facts">
          {facts.map(([label, value]) => (
            <div className="detail-row" key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <div className="draft-actions">
          <ConfirmExpenseDraftForm draftId={draft.id} />
          <DiscardDraftForm draftId={draft.id} />
        </div>
      </div>
    </section>
  );
}

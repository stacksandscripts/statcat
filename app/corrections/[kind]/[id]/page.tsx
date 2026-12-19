import Link from 'next/link';
import { getFeatures } from '@/lib/features';
import { notFound } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { requireCapability } from '@/lib/auth/current';
import { can } from '@/lib/auth/authorize';
import { openDraftFor } from '@/lib/claude/drafts';
import { loadCorrectable } from '@/lib/corrections/entries';
import { correctionPath, entryHome, isEntryKind, KIND_NAME } from '@/lib/corrections/kinds';
import { listExpenseCategories } from '@/lib/revenue/queries';
import { currentShop } from '@/lib/shops/current';
import { CorrectForm, VoidForm } from './correction-flow';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Correct or void' };

/**
 * One recorded entry, and the two things that can be done to it.
 *
 * Its own page, reached from a quiet link beside the entry, so changing what
 * was recorded is never something done in passing on the page where the day
 * is entered. Administrators and the owner only: anyone else is refused here,
 * by the action, and by the mutation beneath it.
 */
export default async function CorrectionPage({
  params,
  searchParams,
}: {
  params: Promise<{ kind: string; id: string }>;
  searchParams: Promise<{ do?: string; draft?: string }>;
}) {
  const { kind, id: rawId } = await params;
  const id = Number(rawId);
  if (!isEntryKind(kind) || !/^[1-9][0-9]{0,15}$/.test(rawId)) notFound();

  const path = correctionPath(kind, id);
  const user = await requireCapability('revenue:correct', path);
  const shopId = (await currentShop()).id;
  const entry = await loadCorrectable(shopId, kind, id, {
    seesPay: can(user, 'pay:read'),
  });
  if (!entry) notFound();

  const salaryCategoryIds =
    kind === 'expense'
      ? (await listExpenseCategories())
          .filter((category) => category.paysStaff)
          .map((category) => String(category.id))
      : [];

  const { do: chosen, draft: draftParam } = await searchParams;
  const mode = chosen === 'correct' || chosen === 'void' ? chosen : null;

  // A draft an AI assistant proposed for this entry (lib/claude/drafts.ts):
  // its values fill the form, and confirming here marks it confirmed. Only
  // while it is open and the entry is still at the version it was proposed
  // against; otherwise the form starts from the entry as usual.
  const found =
    mode && draftParam
      ? await openDraftFor(draftParam, { shopId, kind: mode, entryKind: kind, entryId: id })
      : null;
  const draft =
    found && found.entryVersion === entry.version
      ? {
          id: found.id,
          keyLabel: found.keyLabel,
          reason: found.reason ?? '',
          values: Object.fromEntries(
            Object.entries(found.proposal).map(([name, value]) => [name, String(value ?? '')]),
          ),
        }
      : null;

  return (
    <AppShell user={user}>
      <main className="page">
        <div className="page-head">
          <div>
            <h1>Correct or void the {KIND_NAME[kind]}</h1>
            <p>{entry.title}</p>
          </div>
          <div className="head-actions">
            <Link
              href={entryHome(kind, entry.businessDate, await getFeatures())}
              className="button secondary"
            >
              Back without changing anything
            </Link>
          </div>
        </div>

        {entry.closedBecause ? (
          <p className="notice" role="status">
            {entry.closedBecause}
          </p>
        ) : (
          <>
            <nav className="segmented correction-choice" aria-label="What to do">
              <Link
                href={`${path}?do=correct`}
                aria-current={mode === 'correct' ? 'true' : undefined}
              >
                Correct the figures
              </Link>
              <Link href={`${path}?do=void`} aria-current={mode === 'void' ? 'true' : undefined}>
                Void the entry
              </Link>
            </nav>

            {draft ? (
              <p className="notice draft-notice" role="note">
                Filled in from a draft an AI assistant proposed with the key {draft.keyLabel}.
                Nothing is saved until you check it and confirm it.
              </p>
            ) : null}

            {mode ? (
              <section className="panel">
                <div className="panel-head">
                  <h2>{mode === 'correct' ? 'Correct the figures' : 'Void the entry'}</h2>
                  <span className="muted small">
                    {mode === 'correct'
                      ? 'Fixes the entry in place. The history keeps what it was and why it changed.'
                      : 'Takes the entry out of every total. It stays readable in the history.'}
                  </span>
                </div>
                <div className="panel-body">
                  {/* Keyed per mode and version, so a reload after someone
                      else's change starts from their figures. */}
                  {mode === 'correct' ? (
                    <CorrectForm
                      key={`c${entry.version}`}
                      entry={entry}
                      salaryCategoryIds={salaryCategoryIds}
                      draft={draft}
                    />
                  ) : (
                    <VoidForm key={`v${entry.version}`} entry={entry} draft={draft} />
                  )}
                </div>
              </section>
            ) : (
              <p className="muted">Choose whether to correct the figures or void the entry.</p>
            )}
          </>
        )}
      </main>
    </AppShell>
  );
}

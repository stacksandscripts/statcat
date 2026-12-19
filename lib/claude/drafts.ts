import type { Pool, PoolClient } from 'pg';
import type { Capability, Principal } from '@/lib/auth/authorize';
import { isEntryKind, type EntryKind } from '@/lib/corrections/kinds';
import { getPool } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import { insertExpense } from '@/lib/revenue/mutations';
import type { ExpenseInput } from '@/lib/revenue/schemas';
import { shopAccessFor, worksIn } from '@/lib/shops/access';

/**
 * Drafts: changes an assistant proposed with a key that may draft (migration
 * 0037). A draft writes nothing to the books. A person signed in to Statcat
 * opens it at /drafts/<id>, checks it on the usual screen and confirms it,
 * and the save is theirs, through the usual action, with every rule it has.
 *
 * The database keeps the rules that matter (SC078, SC079): only a key in
 * force that may draft, in one of its shops, never pay, at most 50 waiting
 * per key, open for 48 hours, and closed once by whoever is signed in.
 */

type Db = Pool | PoolClient;

export type DraftKind = 'expense' | 'correct' | 'void';
export type DraftState = 'open' | 'expired' | 'confirmed' | 'discarded';

/** A new expense, as the expense form would send it. */
export interface ExpenseProposal {
  readonly businessDate: string;
  readonly amountCents: number;
  readonly categoryId: number;
  readonly payeeId: number | null;
  readonly notes: string | null;
}

/** A correction: the correction form's values, by field name. */
export type CorrectionProposal = Readonly<Record<string, string>>;

export interface Draft {
  readonly id: number;
  readonly keyId: number;
  readonly keyLabel: string;
  readonly shopId: number;
  readonly shopName: string;
  readonly kind: DraftKind;
  readonly entryKind: EntryKind | null;
  readonly entryId: number | null;
  readonly entryVersion: number | null;
  readonly proposal: Readonly<Record<string, unknown>>;
  readonly reason: string | null;
  readonly idempotencyKey: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly closedAt: Date | null;
  readonly closedByName: string | null;
  readonly closeNote: string | null;
  readonly state: DraftState;
}

/** A draft that cannot be made or closed, in words for the person or the assistant. */
export class DraftError extends Error {}

export const DRAFT_HOURS = 48;
/** How many drafts one key may have waiting at once (SC079). */
export const OPEN_DRAFTS_PER_KEY = 50;

/** What it takes to confirm, or to discard, each kind of draft. */
export const DRAFT_CAPABILITY: Record<DraftKind, Capability> = {
  expense: 'revenue:write',
  correct: 'revenue:correct',
  void: 'revenue:void',
};

export function draftPath(id: number): string {
  return `/drafts/${id}`;
}

function translate(error: unknown): never {
  const code = (error as { code?: string }).code;
  if (code === 'SC078' || code === 'SC079' || code === 'SC050') {
    throw new DraftError((error as Error).message);
  }
  throw error;
}

const SELECT = `
  SELECT d.id::int AS id, d.key_id::int AS "keyId", k.label AS "keyLabel",
         d.shop_id::int AS "shopId", s.name AS "shopName",
         d.kind, d.entry_kind AS "entryKind", d.entry_id::int AS "entryId",
         d.entry_version AS "entryVersion", d.proposal, d.reason,
         d.idempotency_key AS "idempotencyKey",
         d.created_at AS "createdAt", d.expires_at AS "expiresAt",
         d.closed_at AS "closedAt", coalesce(u.display_name, u.email) AS "closedByName",
         d.close_note AS "closeNote",
         CASE WHEN d.outcome IS NOT NULL THEN d.outcome
              WHEN d.expires_at <= now() THEN 'expired'
              ELSE 'open' END AS state
    FROM claude_drafts d
    JOIN claude_keys k ON k.id = d.key_id
    JOIN shops s ON s.id = d.shop_id
    LEFT JOIN app_users u ON u.id = d.closed_by`;

function shape(row: Draft & { entryKind: string | null }): Draft {
  return { ...row, entryKind: isEntryKind(row.entryKind) ? row.entryKind : null };
}

export interface NewDraft {
  readonly keyId: number;
  readonly shopId: number;
  readonly kind: DraftKind;
  readonly entry?: { readonly kind: EntryKind; readonly id: number; readonly version: number };
  readonly proposal: ExpenseProposal | CorrectionProposal;
  readonly reason?: string | null;
}

/** Stores a draft, as the owner whose key proposed it. */
export async function makeDraft(
  maker: Principal,
  draft: NewDraft,
): Promise<{ id: number; expiresAt: Date }> {
  try {
    return await withActor(maker, async (client) => {
      const { rows } = await client.query<{ id: number; expires_at: Date }>(
        `INSERT INTO claude_drafts
           (key_id, made_by, shop_id, kind, entry_kind, entry_id, entry_version, proposal, reason,
            expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
         RETURNING id::int, expires_at`,
        [
          draft.keyId,
          maker.id,
          draft.shopId,
          draft.kind,
          draft.entry?.kind ?? null,
          draft.entry?.id ?? null,
          draft.entry?.version ?? null,
          JSON.stringify(draft.proposal),
          draft.reason ?? null,
        ],
      );
      return { id: rows[0]!.id, expiresAt: rows[0]!.expires_at };
    });
  } catch (error) {
    translate(error);
  }
}

export async function getDraft(id: number, db: Db = getPool()): Promise<Draft | null> {
  const { rows } = await db.query(`${SELECT} WHERE d.id = $1`, [id]);
  return rows[0] ? shape(rows[0]) : null;
}

/**
 * The draft as someone who works in its shop may see it; null for anyone
 * else, as if there were none. Even a draft's heading names its shop, the
 * key that proposed it and who dealt with it.
 */
export async function getDraftFor(
  userId: string,
  id: number,
  db: Db = getPool(),
): Promise<Draft | null> {
  const draft = await getDraft(id, db);
  if (!draft) return null;
  return worksIn(await shopAccessFor(userId, db), draft.shopId) ? draft : null;
}

/** The newest drafts first: every key's for the owner's page, or one key's. */
export async function listDrafts(
  db: Db = getPool(),
  { keyId, limit = 30 }: { keyId?: number; limit?: number } = {},
): Promise<Draft[]> {
  const { rows } = await db.query(
    `${SELECT} WHERE ($1::bigint IS NULL OR d.key_id = $1)
      ORDER BY d.created_at DESC, d.id DESC LIMIT $2`,
    [keyId ?? null, limit],
  );
  return rows.map(shape);
}

/**
 * Closes an open draft as the person signed in: confirmed once its change is
 * saved, or discarded. A draft already closed by someone else is refused.
 */
export async function closeDraft(
  principal: Principal,
  id: number,
  outcome: 'confirmed' | 'discarded',
  note: string | null = null,
): Promise<void> {
  try {
    await withActor(principal, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE claude_drafts
            SET closed_at = now(), closed_by = $2, outcome = $3, close_note = $4
          WHERE id = $1 AND closed_at IS NULL`,
        [id, principal.id, outcome, note?.trim() || null],
      );
      if (rowCount === 0) throw new DraftError('Someone has already dealt with this draft.');
    });
  } catch (error) {
    if (error instanceof DraftError) throw error;
    translate(error);
  }
}

/**
 * Saves a drafted expense and marks its draft confirmed, as the person signed
 * in, in one transaction: either both happen or neither does. Saved apart, a
 * draft that ran out between the two left an expense in the books under a
 * page saying the draft had expired.
 */
export async function confirmExpenseDraft(
  principal: Principal,
  shopId: number,
  draftId: number,
  input: ExpenseInput,
): Promise<number> {
  try {
    return await withActor(principal, async (client) => {
      const expenseId = await insertExpense(client, principal, shopId, input);
      const { rowCount } = await client.query(
        `UPDATE claude_drafts
            SET closed_at = now(), closed_by = $2, outcome = 'confirmed'
          WHERE id = $1 AND closed_at IS NULL`,
        [draftId, principal.id],
      );
      if (rowCount === 0) throw new DraftError('Someone has already dealt with this draft.');
      return expenseId;
    });
  } catch (error) {
    if (error instanceof DraftError) throw error;
    translate(error);
  }
}

/** The draft that a form names, if it is open and proposes this change. */
export async function openDraftFor(
  raw: FormDataEntryValue | string | null | undefined,
  match: { shopId: number; kind: DraftKind; entryKind?: EntryKind; entryId?: number },
): Promise<Draft | null> {
  const text = typeof raw === 'string' ? raw : '';
  if (!/^[1-9][0-9]{0,15}$/.test(text)) return null;
  const draft = await getDraft(Number(text));
  if (!draft || draft.state !== 'open') return null;
  if (draft.shopId !== match.shopId || draft.kind !== match.kind) return null;
  if (match.entryKind && (draft.entryKind !== match.entryKind || draft.entryId !== match.entryId)) {
    return null;
  }
  return draft;
}

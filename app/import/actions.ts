'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { assertSameOrigin, authorize } from '@/lib/auth/current';
import { shopForForm } from '@/lib/shops/current';
import {
  IMPORT_KINDS,
  MAX_IMPORT_BYTES,
  checkImport,
  type ImportKind,
  type ImportProblem,
} from '@/lib/import/check';
import {
  AlreadyImportedError,
  ImportRowRefusedError,
  loadImportContext,
  saveImport,
} from '@/lib/import/save';

/**
 * Importing a CSV file: check it, then save it.
 *
 * Checking reads the uploaded file and lists every problem, saving nothing.
 * A clean file comes back with its text, which the page holds and sends again
 * to save; saving checks it again in full, since the lists or the recorded
 * days may have changed in between, and the database checks every row as it
 * is written.
 */

export interface PreviewRow {
  readonly line: number;
  readonly date: string;
  readonly amountCents: number;
  /** For expenses: the category and who was paid. */
  readonly detail: string | null;
  readonly notes: string | null;
}

export interface ImportState {
  readonly error?: string;
  readonly kind?: ImportKind;
  readonly fileName?: string;
  readonly problems?: readonly ImportProblem[];
  /** A clean file, ready to save. */
  readonly ready?: {
    readonly csv: string;
    readonly importKey: string;
    readonly count: number;
    readonly from: string;
    readonly to: string;
    readonly totalCents: number;
    readonly rows: readonly PreviewRow[];
  };
  /** How many entries were saved. */
  readonly saved?: number;
}

/** Shown in the preview. The rest are saved too; the count says how many. */
const PREVIEW_ROWS = 50;

function kindFrom(formData: FormData): ImportKind | null {
  const kind = formData.get('kind');
  return IMPORT_KINDS.find((candidate) => candidate === kind) ?? null;
}

/** A file name fit to show and to record as the audit reason. */
function cleanFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120);
  return clean || 'file.csv';
}

export async function importAction(_prev: ImportState, formData: FormData): Promise<ImportState> {
  await assertSameOrigin();
  const auth = await authorize('entries:import');
  if (!auth.ok) return { error: 'Only an administrator or the owner can import entries.' };
  const inShop = await shopForForm(formData);
  if (!inShop.ok) return { error: inShop.error };
  const kind = kindFrom(formData);
  if (!kind) return { error: 'Choose what the file holds: daily revenue or expenses.' };

  const saving = formData.get('intent') === 'save';
  let text: string;
  let fileName: string;
  if (saving) {
    const csv = formData.get('csv');
    if (typeof csv !== 'string' || csv.length === 0) {
      return { kind, error: 'The checked file was lost. Choose it again.' };
    }
    text = csv;
    fileName = cleanFileName(String(formData.get('fileName') ?? ''));
  } else {
    const file = formData.get('file');
    if (!(file instanceof File) || file.size === 0) {
      return { kind, error: 'Choose a CSV file to check.' };
    }
    if (file.size > MAX_IMPORT_BYTES) {
      return {
        kind,
        error: `That file is ${Math.ceil(file.size / 1024)} KB. Files up to ${MAX_IMPORT_BYTES / 1024} KB can be imported; split it into smaller ones.`,
      };
    }
    text = await file.text();
    fileName = cleanFileName(file.name);
  }
  if (text.length > MAX_IMPORT_BYTES) {
    return {
      kind,
      fileName,
      error: 'That file is too large to import. Split it into smaller ones.',
    };
  }

  const shopId = inShop.shop.id;
  const checked = checkImport(kind, text, await loadImportContext(shopId));
  if (checked.problems.length > 0) {
    return { kind, fileName, problems: checked.problems };
  }

  if (!saving) {
    const rows: PreviewRow[] =
      checked.kind === 'revenue'
        ? checked.rows.map((row) => ({
            line: row.line,
            date: row.businessDate,
            amountCents: row.amountCents,
            detail: null,
            notes: row.notes,
          }))
        : checked.rows.map((row) => ({
            line: row.line,
            date: row.businessDate,
            amountCents: row.amountCents,
            detail: `${row.categoryName} · ${row.paidTo}`,
            notes: row.notes,
          }));
    const dates = rows.map((row) => row.date).sort();
    return {
      kind,
      fileName,
      ready: {
        csv: text,
        importKey: randomUUID(),
        count: rows.length,
        from: dates[0]!,
        to: dates.at(-1)!,
        totalCents: rows.reduce((sum, row) => sum + row.amountCents, 0),
        rows: rows.slice(0, PREVIEW_ROWS),
      },
    };
  }

  const importKey = String(formData.get('importKey') ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(importKey)) {
    return { kind, fileName, error: 'The checked file was lost. Choose it again.' };
  }
  try {
    const saved = await saveImport(auth.principal, shopId, checked, { importKey, fileName });
    revalidatePath('/', 'layout');
    return { kind, fileName, saved };
  } catch (error) {
    if (error instanceof ImportRowRefusedError) {
      return {
        kind,
        fileName,
        problems: [{ line: error.line, message: `${error.message} Nothing was saved.` }],
      };
    }
    if (error instanceof AlreadyImportedError) return { kind, fileName, error: error.message };
    throw error;
  }
}

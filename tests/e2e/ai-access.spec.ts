import { expect, test, type Page } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { openAdminMenu } from './menu';
import { signInShop } from './shop-choice';
import { ADMIN_EMAIL, MEMBER_EMAIL, OWNER_EMAIL } from './seed-users';
import { E2E_PAYEE } from './payee';
import { FIRST_SHOP, SECOND_SHOP } from './global-setup';

/**
 * AI access (/ai): the owner makes a key, sees it once, finds it in
 * the list with what it reads, sees the assistant's calls, and revokes it with a
 * reason. An administrator has neither the page nor the link. The MCP
 * service itself is not started; the calls shown are written straight into
 * the log as it writes them. Every name is invented.
 *
 * Then drafts an assistant proposed (/drafts/<id>): the owner saves a drafted
 * expense, confirms a drafted correction on the usual correction page with
 * its values filled in, and discards a drafted void; a member cannot open
 * one. The drafts are written straight into the table as the MCP service
 * writes them, under a key made here. Their days are in 2198, swept before
 * each run with the other far-future years. One file with the keys, so the
 * sweeps of the two never run at once.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

function pool(): Pool {
  return new Pool({
    connectionString: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
  });
}

async function sweep(): Promise<void> {
  const db = pool();
  try {
    await db.query('ALTER TABLE activity_log DISABLE TRIGGER activity_log_immutable');
    await db.query(`DELETE FROM activity_log WHERE action = 'claude_call'`);
    await db.query('ALTER TABLE activity_log ENABLE TRIGGER activity_log_immutable');
    for (const table of ['claude_drafts', 'claude_key_shops', 'claude_keys']) {
      await db.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
      await db.query(`DELETE FROM ${table}`);
      await db.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
    }
  } finally {
    await db.end();
  }
}

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await page.waitForURL('/');
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });

test.describe.configure({ mode: 'serial' });
test.beforeEach(sweep);
test.afterAll(sweep);

test('the owner makes a key, sees it once, sees its calls and revokes it', async ({ page }) => {
  await signIn(page, OWNER_EMAIL);
  await openAdminMenu(page);
  await nav(page).getByRole('link', { name: 'AI access' }).click();
  await page.waitForURL('/ai');
  await expect(page.getByRole('heading', { level: 1, name: 'AI access' })).toBeVisible();
  await expect(page.getByText('Anthropic for Claude, OpenAI')).toBeVisible();
  const keys = page.getByRole('table', { name: /Each key with what it reads/ });
  await expect(page.getByText('No keys yet.')).toBeVisible();

  // With two shops nothing is chosen for the owner: no shop is the default.
  const form = page.getByRole('form', { name: 'Make a key' });
  await form.getByLabel('Name', { exact: true }).fill('Office laptop');
  await expect(form.getByLabel(FIRST_SHOP, { exact: true })).not.toBeChecked();
  await expect(form.getByLabel(SECOND_SHOP, { exact: true })).not.toBeChecked();
  await form.getByRole('button', { name: 'Make key' }).click();
  await expect(form.getByText('Choose the shops the key can read, or every shop.')).toBeVisible();
  // Kept, so only the missing choice needs making.
  await expect(form.getByLabel('Name', { exact: true })).toHaveValue('Office laptop');

  // Books, stock and what is owed by default; pay and bank only by choice.
  await expect(form.getByLabel('Books', { exact: true })).toBeChecked();
  await expect(form.getByLabel('Pay', { exact: true })).not.toBeChecked();
  await expect(form.getByLabel('Bank balances', { exact: true })).not.toBeChecked();
  await expect(form.getByLabel('Drafts', { exact: true })).not.toBeChecked();
  await form.getByLabel(FIRST_SHOP, { exact: true }).check();
  await form.getByLabel('Stock', { exact: true }).uncheck();
  await form.getByLabel('Lasts', { exact: true }).selectOption('30');
  await form.getByRole('button', { name: 'Make key' }).click();

  const once = page.getByRole('status', { name: 'Key for Office laptop' });
  const shown = once.getByLabel('The new key');
  await expect(shown).toHaveValue(/^statcat_ck_[A-Za-z0-9_-]{43}$/);
  const token = await shown.inputValue();
  /** One app's slip, by its heading. */
  const slip = (name: string) =>
    once.locator('details', { has: page.locator('summary', { hasText: name }) });
  // The Claude Code plugin: the connection and the skill in one download.
  await once.getByText('Claude Code plugin', { exact: true }).click();
  const pluginLink = once.getByRole('link', { name: 'the Statcat plugin' });
  await expect(pluginLink).toHaveAttribute('href', '/ai/bridge/statcat-plugin.zip');
  await expect(slip('Claude Code plugin').locator('pre').first()).toContainText(
    'claude plugin install statcat@statcat',
  );
  await expect(slip('Claude Code plugin').locator('pre').nth(1)).toContainText('https://');
  await expect(once.getByText('Claude Code settings for that computer')).toBeVisible();
  await once.getByText('Claude Code settings for that computer').click();
  await expect(slip('Claude Code settings').locator('pre')).toContainText(
    'Bearer ${STATCAT_AI_KEY}',
  );
  // Codex reads the same key, named the same, from the environment.
  await once.getByText('Codex settings for that computer').click();
  const codex = slip('Codex settings').locator('pre');
  await expect(codex).toContainText('bearer_token_env_var = "STATCAT_AI_KEY"');
  await expect(codex).toContainText('[mcp_servers.statcat]');
  // Any other MCP app, whatever its model: the address and the header.
  await once.getByText('Any other MCP app').click();
  await expect(slip('Any other MCP app').locator('pre')).toContainText(
    'Authorization: Bearer <the key>',
  );
  // Claude Desktop: the extension to download, then the address to paste in.
  await once.getByText('Claude Desktop', { exact: true }).click();
  const extension = once.getByRole('link', { name: 'the Statcat extension' });
  await expect(extension).toHaveAttribute('href', '/ai/bridge/statcat.mcpb');
  await expect(slip('Claude Desktop').locator('pre')).toContainText('https://');
  // Any app that only starts a program: the bridge, given the address and key.
  await once.getByText('Apps that start a local command').click();
  await expect(once.getByRole('link', { name: 'the bridge' })).toHaveAttribute(
    'href',
    '/ai/bridge/statcat-bridge.mjs',
  );
  await expect(slip('Apps that start a local command').locator('pre')).toContainText(
    'STATCAT_AI_KEY=<the key>',
  );
  // The skill alone, for Claude Desktop and Codex.
  await once.getByText('The Statcat skill', { exact: true }).click();
  const skillLink = once.getByRole('link', { name: 'the skill' });
  await expect(skillLink).toHaveAttribute('href', '/ai/bridge/statcat-skill.zip');
  const extensionDownload = page.waitForEvent('download');
  await extension.click();
  const mcpb = await extensionDownload;
  expect(mcpb.suggestedFilename()).toBe('statcat.mcpb');
  const zipped = readFileSync((await mcpb.path())!);
  expect(zipped.subarray(0, 2).toString()).toBe('PK');
  expect(zipped.includes('server/statcat-bridge.mjs')).toBe(true);
  const bridgeDownload = page.waitForEvent('download');
  await once.getByRole('link', { name: 'the bridge' }).click();
  const script = await bridgeDownload;
  expect(script.suggestedFilename()).toBe('statcat-bridge.mjs');
  expect(readFileSync((await script.path())!, 'utf8')).toContain('STATCAT_AI_KEY');
  const pluginDownload = page.waitForEvent('download');
  await pluginLink.click();
  const pluginZip = await pluginDownload;
  expect(pluginZip.suggestedFilename()).toBe('statcat-plugin.zip');
  const pluginBytes = readFileSync((await pluginZip.path())!);
  expect(pluginBytes.subarray(0, 2).toString()).toBe('PK');
  expect(pluginBytes.includes('statcat/.claude-plugin/plugin.json')).toBe(true);
  expect(pluginBytes.includes('statcat/skills/statcat/SKILL.md')).toBe(true);
  const skillDownload = page.waitForEvent('download');
  await skillLink.click();
  const skillZip = await skillDownload;
  expect(skillZip.suggestedFilename()).toBe('statcat-skill.zip');
  expect(readFileSync((await skillZip.path())!).includes('statcat/SKILL.md')).toBe(true);
  for (const settings of await once.locator('pre').all()) {
    await expect(settings).not.toContainText(token);
  }
  // On a phone the settings scroll inside their box; the slip stays on screen.
  await page.setViewportSize({ width: 390, height: 844 });
  const copy = once.getByRole('button', { name: 'Copy the key' });
  await copy.scrollIntoViewIfNeeded();
  await expect(copy).toBeInViewport({ ratio: 1 });
  expect(await once.evaluate((slip) => slip.scrollWidth <= slip.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 900 });

  // The key shown is the one stored, as a hash only.
  const db = pool();
  let keyId: number;
  try {
    const { rows } = await db.query<{ id: string; label: string; scopes: string[] }>(
      `SELECT id, label, scopes FROM claude_keys WHERE token_hash = $1`,
      [createHash('sha256').update(token).digest('base64url')],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ label: 'Office laptop', scopes: ['books', 'owed'] });
    keyId = Number(rows[0]!.id);
    const shopId = await db.query<{ id: string }>(`SELECT id FROM shops WHERE name = $1`, [
      FIRST_SHOP,
    ]);
    for (const tool of ['report_summary', 'bank_balances']) {
      await db.query(
        `INSERT INTO activity_log (actor_id, action, detail)
         SELECT made_by, 'claude_call', $2::jsonb FROM claude_keys WHERE id = $1`,
        [
          keyId,
          JSON.stringify({
            key_id: keyId,
            tool,
            shop_id: Number(shopId.rows[0]!.id),
            from: '2031-03-01',
            to: '2031-03-07',
            rows: 7,
            outcome: tool === 'report_summary' ? 'ok' : 'refused',
            ms: 12,
          }),
        ],
      );
    }
  } finally {
    await db.end();
  }

  // Only the four downloads are handed out.
  expect((await page.goto('/ai/bridge/package.json'))?.status()).toBe(404);

  // The list, after a fresh page: no key is shown again, only its last characters.
  await page.goto('/ai');
  await expect(page.getByLabel('The new key')).toHaveCount(0);
  const row = keys.getByRole('row', { name: /Office laptop/ });
  await expect(row).toContainText(`…${token.slice(-4)}`);
  await expect(row).toContainText('Books, Money owed');
  await expect(row).toContainText(FIRST_SHOP);
  await expect(row).toContainText('In force');
  await expect(row).not.toContainText('Never');

  const calls = page.getByRole('table', { name: /The latest questions the assistant asked/ });
  const call = calls.getByRole('row', { name: /Report summary/ });
  await expect(call).toContainText('Office laptop');
  await expect(call).toContainText(FIRST_SHOP);
  await expect(call).toContainText('Answered');
  // Every tool by its name, the pay and bank ones included.
  await expect(calls.getByRole('row', { name: /Bank balances/ })).toContainText('Refused');
  await expect(calls).not.toContainText('bank_balances');
  await expect(page.getByRole('region', { name: 'AI access at a glance' })).toContainText('2');

  // Revoking asks first and asks why; the way out changes nothing.
  await row.getByRole('button', { name: 'Revoke' }).click();
  const dialog = page.getByRole('dialog', { name: 'Revoke the key Office laptop?' });
  await dialog.getByRole('button', { name: 'Keep the key' }).click();
  await expect(row).toContainText('In force');
  await row.getByRole('button', { name: 'Revoke' }).click();
  await dialog.getByLabel('Why').fill('Laptop replaced');
  await dialog.getByRole('button', { name: 'Revoke key', exact: true }).click();
  await expect(row).toContainText('Revoked');
  await expect(row).toContainText('Laptop replaced');
  await expect(row.getByRole('button', { name: 'Revoke' })).toHaveCount(0);
});

test('an administrator has no AI access page', async ({ page }) => {
  await signIn(page, ADMIN_EMAIL);
  await openAdminMenu(page);
  await expect(nav(page).getByRole('link', { name: 'AI access' })).toHaveCount(0);
  const response = await page.goto('/ai');
  expect(response?.status()).toBe(403);
  await expect(page.getByRole('heading', { level: 1, name: 'AI access' })).toHaveCount(0);
  // Nor the bridge downloads.
  expect((await page.goto('/ai/bridge/statcat.mcpb'))?.status()).toBe(403);
  expect((await page.goto('/ai/bridge/statcat-plugin.zip'))?.status()).toBe(403);
});

// --- Drafts -------------------------------------------------------------

interface Seeded {
  readonly keyId: number;
  readonly shopId: number;
  readonly categoryId: number;
  readonly payeeId: number;
}

/** A key that may draft, made as the owner, for every shop. */
async function seed(): Promise<Seeded> {
  const db = pool();
  try {
    const owner = await db.query<{ id: string }>(`SELECT id FROM app_users WHERE email = $1`, [
      OWNER_EMAIL,
    ]);
    const key = await db.query<{ id: number }>(
      `INSERT INTO claude_keys (label, token_hash, token_hint, made_by, all_shops, scopes, expires_at)
       VALUES ('Office laptop', $1, 'Dr4f', $2, true, '{books,drafts}', now() + interval '30 days')
       RETURNING id::int`,
      [randomBytes(32).toString('base64url'), owner.rows[0]!.id],
    );
    const shop = await db.query<{ id: number }>(`SELECT id::int FROM shops WHERE name = $1`, [
      FIRST_SHOP,
    ]);
    const tagged = await db.query<{ category_id: number; payee_id: number }>(
      `SELECT pc.category_id::int, pc.payee_id::int
         FROM payee_categories pc
         JOIN payees p ON p.id = pc.payee_id
         JOIN expense_categories c ON c.id = pc.category_id
        WHERE p.name = $1 AND pc.is_active AND c.is_active AND NOT c.pays_staff
        ORDER BY c.sort_order, c.id LIMIT 1`,
      [E2E_PAYEE],
    );
    return {
      keyId: key.rows[0]!.id,
      shopId: shop.rows[0]!.id,
      categoryId: tagged.rows[0]!.category_id,
      payeeId: tagged.rows[0]!.payee_id,
    };
  } finally {
    await db.end();
  }
}

async function draft(
  seeded: Seeded,
  kind: 'expense' | 'correct' | 'void',
  proposal: Record<string, unknown>,
  entry?: { id: number; version: number },
  reason: string | null = null,
): Promise<number> {
  const db = pool();
  try {
    const owner = await db.query<{ made_by: string }>(
      `SELECT made_by FROM claude_keys WHERE id = $1`,
      [seeded.keyId],
    );
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO claude_drafts (key_id, made_by, shop_id, kind, entry_kind, entry_id, entry_version,
                                  proposal, reason, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now()) RETURNING id::int`,
      [
        seeded.keyId,
        owner.rows[0]!.made_by,
        seeded.shopId,
        kind,
        entry ? 'expense' : null,
        entry?.id ?? null,
        entry?.version ?? null,
        JSON.stringify(proposal),
        reason,
      ],
    );
    return rows[0]!.id;
  } finally {
    await db.end();
  }
}

/** A day in 2198 for this worker, so parallel workers and retries never share one. */
function day(n: number): string {
  const offset = test.info().workerIndex * 10 + n;
  return new Date(Date.UTC(2198, 0, 1) + offset * 86_400_000).toISOString().slice(0, 10);
}

test('the owner saves a drafted expense, then confirms a drafted correction of it', async ({
  page,
}) => {
  const seeded = await seed();
  const date = day(1);
  const expenseDraft = await draft(seeded, 'expense', {
    businessDate: date,
    amountCents: 2_750,
    categoryId: seeded.categoryId,
    payeeId: seeded.payeeId,
    notes: 'Drafted by the assistant',
  });

  await signIn(page, OWNER_EMAIL);
  await page.goto(`/drafts/${expenseDraft}`);
  await expect(page.getByRole('heading', { level: 1, name: 'A drafted expense' })).toBeVisible();
  await expect(page.getByText('Nothing is saved until you confirm it.')).toBeVisible();
  await expect(page.getByText('with the key Office laptop')).toBeVisible();
  const facts = page.locator('.draft-facts');
  await expect(facts).toContainText(E2E_PAYEE);
  await expect(facts).toContainText('27.50');
  await expect(facts).toContainText('Drafted by the assistant');
  await page.getByRole('button', { name: /Record this expense/ }).click();
  await expect(page.getByText(/^Confirmed by .*It is saved like any other entry\./)).toBeVisible();
  await expect(page.getByRole('button', { name: /Record this expense/ })).toHaveCount(0);

  const db = pool();
  let expense: { id: number; version: number };
  try {
    const { rows } = await db.query<{ id: number; version: number; amount_cents: number }>(
      `SELECT e.id::int, e.version, e.amount_cents::int FROM expenses e
         JOIN claude_drafts d ON d.idempotency_key = e.idempotency_key
        WHERE d.id = $1`,
      [expenseDraft],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.amount_cents).toBe(2_750);
    expense = rows[0]!;
  } finally {
    await db.end();
  }

  // A correction of it: checked on the draft, confirmed on the correction page.
  const correction = await draft(
    seeded,
    'correct',
    { amount: '31.25' },
    expense,
    'The receipt says 31.25',
  );
  await page.goto(`/drafts/${correction}`);
  await expect(page.getByRole('heading', { level: 1, name: 'A drafted correction' })).toBeVisible();
  await expect(page.locator('.change-table')).toContainText('31.25');
  await expect(page.getByText('The receipt says 31.25')).toBeVisible();
  await page.getByRole('link', { name: 'Check and confirm the correction' }).click();
  await expect(page.getByText('Filled in from a draft an AI assistant proposed')).toBeVisible();
  const form = page.getByRole('form', { name: 'Correct this entry' });
  await expect(form.getByLabel('Amount')).toHaveValue('31.25');
  await expect(form.getByLabel('Reason for the correction')).toHaveValue('The receipt says 31.25');
  await form.getByRole('button', { name: 'Review correction' }).click();
  await form.getByRole('button', { name: /Confirm correction/ }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/corrections/'));

  await page.goto(`/drafts/${correction}`);
  await expect(page.getByText(/^Confirmed by /)).toBeVisible();
  const check = pool();
  try {
    const { rows } = await check.query(`SELECT amount_cents::int FROM expenses WHERE id = $1`, [
      expense.id,
    ]);
    expect(rows[0]).toEqual({ amount_cents: 3_125 });
  } finally {
    await check.end();
  }

  // Both on the owner's page, by what they were.
  await page.goto('/ai');
  const drafts = page.getByRole('table', { name: /Changes an assistant proposed/ });
  await expect(drafts.getByRole('row', { name: /A new expense/ })).toContainText('Confirmed');
  await expect(drafts.getByRole('row', { name: /Correct the expense/ })).toContainText('Confirmed');
});

test('a drafted void is discarded with a note, and a member cannot open it', async ({
  page,
  browser,
}) => {
  const seeded = await seed();
  const date = day(2);
  const db = pool();
  let expense: { id: number; version: number };
  try {
    const { rows } = await db.query<{ id: number; version: number }>(
      `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id, notes)
       VALUES ($1, $2, 1_500, $3, $4, 'Entered twice') RETURNING id::int, version`,
      [seeded.shopId, date, seeded.categoryId, seeded.payeeId],
    );
    expense = rows[0]!;
  } finally {
    await db.end();
  }
  const voidDraft = await draft(seeded, 'void', {}, expense, 'It looks entered twice');

  const member = await browser.newContext();
  const memberPage = await member.newPage();
  await signIn(memberPage, MEMBER_EMAIL);
  const refused = await memberPage.goto(`/drafts/${voidDraft}`);
  expect(refused?.status()).toBe(403);
  await member.close();

  await signIn(page, OWNER_EMAIL);
  await page.goto(`/drafts/${voidDraft}`);
  await expect(page.getByRole('heading', { level: 1, name: 'A drafted void' })).toBeVisible();
  await page.getByRole('button', { name: 'Discard the draft' }).click();
  const dialog = page.getByRole('dialog', { name: 'Discard this draft?' });
  await dialog.getByLabel('Note (optional)').fill('Two separate deliveries');
  await dialog.getByRole('button', { name: 'Discard draft', exact: true }).click();
  await expect(
    page.getByText(/Discarded by .*: Two separate deliveries\. Nothing was saved\./),
  ).toBeVisible();

  const check = pool();
  try {
    const { rows } = await check.query(`SELECT voided_at FROM expenses WHERE id = $1`, [
      expense.id,
    ]);
    expect(rows[0]).toEqual({ voided_at: null });
  } finally {
    await check.end();
  }
});

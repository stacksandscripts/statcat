import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { readFile } from 'node:fs/promises';
import process from 'node:process';

/**
 * Clean-database checks.
 *
 * These assert that migrating a fresh database forward produces exactly the
 * objects the application depends on. A trigger that silently failed to be
 * created would leave every rule it enforces untested elsewhere, so the objects
 * themselves are verified rather than only their behaviour.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

let pool: Pool;

beforeAll(() => {
  pool = new Pool({ connectionString: OWNER_URL, max: 2 });
});

afterAll(async () => {
  await pool.end();
});

const EXPECTED_TABLES = [
  'activity_log',
  'app_users',
  'auth_events',
  'backup_runs',
  // Migration 0035: bank balances through SimpleFIN.
  'bank_accounts',
  'bank_balances',
  'bank_links',
  // Migration 0033: repeating bills, and the periods passed over.
  'bill_schedule_skips',
  'bill_schedules',
  'brands',
  // Product sales, of products whose type says how they are sold.
  'bulk_sales',
  // The business's settings, and every logo it has uploaded.
  'business_logos',
  'business_settings',
  'buyers',
  'cash_loans',
  // Migration 0036: the keys Claude reads the books with.
  'claude_drafts',
  'claude_key_shops',
  'claude_keys',
  'closed_periods',
  'counter_revenue_lines',
  'daily_revenue',
  'deferred_payments',
  'deferred_sales',
  'expense_categories',
  'expenses',
  // Migration 0008: invoices, several sale lines under one number.
  'invoices',
  'loan_repayments',
  // Migration 0044: money in that is not revenue.
  'money_in',
  'pack_receipts',
  // Migration 0033: who any other expense is paid to, and under which categories.
  'payee_categories',
  'payees',
  // Migration 0045: each cost a product has had, by day.
  'product_costs',
  // Migration 0027: saved selling prices.
  'product_prices',
  'product_sizes',
  'product_types',
  // Migration 0009: a product's sizes or colours, each with its own stock.
  'product_variants',
  'products',
  // Migration 0020: one-time codes for when the authenticator app is lost.
  'recovery_codes',
  // Each daily check for a newer release (ops/update-check).
  'release_checks',
  'revenue_audit',
  'revenue_lines',
  // Migration 0029: returns and refunds.
  'sale_returns',
  'sessions',
  // The one-time code that opens first-run setup.
  'setup_code',
  'shops',
  // Migration 0020: sign-ins waiting for their second step.
  'sign_in_challenges',
  // Migration 0032: the people salary is paid to.
  'staff',
  // Migration 0023: the shops each person works in.
  'staff_shops',
  // Migration 0015: each shop's running total of each product and variant.
  'stock_balances',
  // Migration 0034: stock received and adjusted, and the products it is of.
  'stock_movements',
  // Migration 0030: stock counts.
  'stocktake_lines',
  'stocktakes',
  // Migration 0040: how much space the install uses (ops/backup/storage.sh).
  'storage_samples',
  // Migration 0032: bills from suppliers.
  'supplier_bills',
  // Migration 0016: the owner's sales tax rates.
  'tax_rates',
  // Migration 0047: the daily till check.
  'till_checks',
  // Migration 0020: the authenticator app each account set up.
  'two_step_secrets',
  // Migration 0055: updates the owner asked for in Settings.
  'update_requests',
  // Migration 0018: the shops each account works in.
  'user_shops',
  'varieties',
];

describe('schema objects', () => {
  it('creates every expected table and nothing unexpected', async () => {
    const { rows } = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema='public' AND table_type='BASE TABLE'
         AND table_name NOT LIKE '\\_\\_drizzle%'
       ORDER BY table_name`,
    );
    expect(rows.map((r) => r.table_name)).toEqual(EXPECTED_TABLES);
  });

  it('lets the application append to the auth trail but never rewrite it', async () => {
    // auth_events is append-only, but the default privileges would grant UPDATE
    // on it like any other table. The trail of failed logins and lockouts
    // is the only record of an intrusion attempt, so it is the first thing an
    // intruder would edit.
    const { rows } = await pool.query<{ privilege_type: string }>(
      `SELECT privilege_type FROM information_schema.role_table_grants
       WHERE grantee='statcat_app' AND table_name='auth_events'
       ORDER BY privilege_type`,
    );
    expect(rows.map((r) => r.privilege_type)).toEqual(['INSERT', 'SELECT']);

    // And a trigger, so the owner cannot quietly rewrite it either.
    const triggers = await pool.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       WHERE c.relname = 'auth_events' AND NOT t.tgisinternal`,
    );
    expect(triggers.rows.map((r) => r.tgname)).toEqual(['auth_events_immutable']);
  });

  it('lets the application read backup history but never write it', async () => {
    // The baseline sets default privileges granting SELECT, INSERT and UPDATE
    // on every table, so a GRANT SELECT alone does not
    // restrict anything. Without the matching REVOKE the application could
    // write a row claiming a backup succeeded.
    const { rows } = await pool.query<{ privilege_type: string }>(
      `SELECT privilege_type FROM information_schema.role_table_grants
       WHERE grantee='statcat_app' AND table_name='backup_runs'
       ORDER BY privilege_type`,
    );
    expect(rows.map((r) => r.privilege_type)).toEqual(['SELECT']);
  });

  it('lets the application read release checks but never write them', async () => {
    // Same reason as backup_runs: the app must not be able to claim a check,
    // or hide a newer release, by writing a row of its own.
    const { rows } = await pool.query<{ privilege_type: string }>(
      `SELECT privilege_type FROM information_schema.role_table_grants
       WHERE grantee='statcat_app' AND table_name='release_checks'
       ORDER BY privilege_type`,
    );
    expect(rows.map((r) => r.privilege_type)).toEqual(['SELECT']);
  });

  it('lets the application ask for an update but never say how it went', async () => {
    const { rows } = await pool.query<{ privilege_type: string }>(
      `SELECT privilege_type FROM information_schema.role_table_grants
       WHERE grantee='statcat_app' AND table_name='update_requests'
       ORDER BY privilege_type`,
    );
    expect(rows.map((r) => r.privilege_type)).toEqual(['INSERT', 'SELECT']);
  });

  it('installs the audit, versioning, and guard triggers on all three business tables', async () => {
    const { rows } = await pool.query<{ table_name: string; trigger_name: string }>(
      `SELECT event_object_table AS table_name, trigger_name
       FROM information_schema.triggers
       WHERE trigger_schema='public'
       GROUP BY 1,2 ORDER BY 1,2`,
    );
    const byTable = new Map<string, string[]>();
    for (const r of rows) {
      byTable.set(r.table_name, [...(byTable.get(r.table_name) ?? []), r.trigger_name]);
    }

    for (const table of ['daily_revenue', 'expenses', 'bulk_sales', 'counter_revenue_lines']) {
      expect(byTable.get(table)).toEqual(
        [
          `${table}_audit`,
          `${table}_closed_period`,
          // Migration 0004: an entry cannot be dated far in the future.
          `${table}_entry_date`,
          // Migration 0018. The application holds INSERT on the version column
          // and cannot be made not to, so the initial value is pinned here
          // rather than by a grant.
          `${table}_initial_version`,
          // Migration 0027: a day counted in lines equals their sum, checked
          // at commit from both sides.
          ...(table === 'daily_revenue' ? ['daily_revenue_lines_total'] : []),
          ...(table === 'counter_revenue_lines' ? ['counter_revenue_lines_total'] : []),
          // Migration 0046: a line's entry keeps the tax rate it was taken under.
          ...(table === 'counter_revenue_lines' ? ['counter_revenue_lines_tax'] : []),
          // Migration 0031: a written-off loan's bad debt changes only with it.
          ...(table === 'expenses' ? ['expenses_bad_debt_unchanged'] : []),
          // Migration 0032: salary names who it paid, and only salary does.
          ...(table === 'expenses' ? ['expenses_staff'] : []),
          // Migration 0033: any other expense names a payee tagged for it.
          ...(table === 'expenses' ? ['expenses_payee'] : []),
          // Migration 0023: salary names someone who works in the shop.
          ...(table === 'expenses' ? ['expenses_staff_shop'] : []),
          // Migration 0025: advances are the owner's, and pay never takes
          // off more than is owed.
          ...(table === 'expenses' ? ['expenses_advance_balance', 'expenses_advance_owner'] : []),
          // Migration 0032: a payment stays within its bill.
          ...(table === 'expenses' ? ['expenses_bill'] : []),
          // Migrations 0034 and 0001: a sale is of its product's brand and
          // name, in a size of its type, and never takes stock below zero.
          ...(table === 'bulk_sales' ? ['bulk_sales_follow_product', 'bulk_sales_stock'] : []),
          // Migration 0009: a line of a product with variants names one.
          ...(table === 'bulk_sales' ? ['bulk_sales_follow_variant'] : []),
          // Migration 0015: a sale moves its shop's running total.
          ...(table === 'bulk_sales' ? ['bulk_sales_balance'] : []),
          // Migration 0027: a percent discount is worked out in cents.
          ...(table === 'bulk_sales' ? ['bulk_sales_zz_discount'] : []),
          // Migration 0049: a sale from a count agrees with its count.
          ...(table === 'bulk_sales' ? ['bulk_sales_count'] : []),
          // Migration 0029: a sale keeps what came back of it.
          ...(table === 'bulk_sales' ? ['bulk_sales_returns'] : []),
          // Migration 0050: a sale off an invoice keeps its type's tax.
          ...(table === 'bulk_sales' ? ['bulk_sales_tax'] : []),
          // A retired shop takes no new entries. Not on a
          // day's line amounts, which follow their day.
          ...(table === 'counter_revenue_lines' ? [] : [`${table}_shop_trading`]),
          // A switched-off feature takes no new entries.
          ...(table === 'bulk_sales' ? ['bulk_sales_feature'] : []),
          // Migration 0008: a line agrees with its invoice, and stays on it.
          ...(table === 'bulk_sales'
            ? ['bulk_sales_invoice_agrees', 'bulk_sales_invoice_fixed']
            : []),
          // Migration 0002: an entry keeps its shop, and a line its day.
          `${table}_links_fixed`,
          // Migration 0018 (shop access): only someone who works at the shop.
          `${table}_shop_access`,
          `${table}_no_delete`,
          `${table}_version`,
        ].sort(),
      );
    }
    expect(byTable.get('revenue_audit')).toEqual(['revenue_audit_immutable']);

    // Migrations 0034 and 0001. Types, sizes and products are audited and
    // versioned and never deleted. How a type is measured is fixed once used
    // (SC021), a counted type gets its "Each", and a size is a whole number
    // of a counted type's units (SC022). Stock entries are whole units of a
    // counted product, and none may take a product below zero.
    expect(byTable.get('product_types')).toEqual([
      'product_types_audit',
      'product_types_count_size',
      'product_types_initial_version',
      'product_types_no_delete',
      'product_types_rules',
      'product_types_version',
    ]);
    expect(byTable.get('product_sizes')).toEqual([
      'product_sizes_audit',
      'product_sizes_initial_version',
      'product_sizes_no_delete',
      'product_sizes_rules',
      'product_sizes_version',
    ]);
    expect(byTable.get('products')).toEqual([
      'products_audit',
      // Migration 0045: each change of cost is kept by day.
      'products_cost_history',
      'products_initial_version',
      'products_no_delete',
      'products_rules',
      'products_version',
    ]);
    // Migration 0009: variants are audited, versioned and never deleted; one
    // keeps its product, and the first waits for no stock on hand (SC044).
    expect(byTable.get('product_variants')).toEqual([
      'product_variants_audit',
      'product_variants_initial_version',
      'product_variants_no_delete',
      'product_variants_rules',
      'product_variants_version',
    ]);
    expect(byTable.get('stock_movements')).toEqual([
      'stock_movements_audit',
      // Migration 0015: an entry moves its shop's running total.
      'stock_movements_balance',
      // Migration 0003: a closed period covers stock entries too.
      'stock_movements_closed_period',
      'stock_movements_entry_date',
      'stock_movements_feature',
      // Migration 0009: stock of a product with variants is by variant.
      'stock_movements_follow_variant',
      'stock_movements_initial_version',
      // Migration 0010: an entry keeps its kind and where a transfer went.
      'stock_movements_kind_fixed',
      'stock_movements_links_fixed',
      'stock_movements_no_delete',
      // Migration 0030: an adjustment says why; a stocktake's stays its own.
      'stock_movements_reason',
      // Migration 0029: stock a return put back is written and voided with it.
      'stock_movements_return',
      // Migration 0018 (shop access): moved only from a shop of one's own.
      'stock_movements_shop_access',
      'stock_movements_shop_trading',
      'stock_movements_stock',
      // Migration 0010: a transfer reaches into the receiving shop's books.
      'stock_movements_transfer',
      'stock_movements_unit',
      'stock_movements_version',
    ]);

    // Migration 0030: a count is fixed, and each line settles its difference.
    expect(byTable.get('stocktakes')).toEqual([
      'stocktakes_audit',
      'stocktakes_closed_period',
      'stocktakes_entry_date',
      'stocktakes_fixed',
      'stocktakes_initial_version',
      'stocktakes_no_delete',
      'stocktakes_shop_access',
      'stocktakes_shop_trading',
    ]);
    expect(byTable.get('stocktake_lines')).toEqual([
      'stocktake_lines_audit',
      'stocktake_lines_count',
      'stocktake_lines_fixed',
      'stocktake_lines_no_delete',
    ]);

    // Migration 0029: a return is fixed once written, puts its stock back,
    // and is held to its shop, its date and the books' closed periods.
    expect(byTable.get('sale_returns')).toEqual([
      'sale_returns_audit',
      'sale_returns_closed_period',
      'sale_returns_entry_date',
      'sale_returns_initial_version',
      'sale_returns_no_delete',
      'sale_returns_restock',
      'sale_returns_rules',
      'sale_returns_shop_access',
      'sale_returns_shop_trading',
      'sale_returns_version',
    ]);

    // Shops and their lines are the owner's (SC029), versioned
    // and audited; a shop keeps its colour, and the last trading one cannot be
    // retired (SC028); a retired shop takes no new lines (SC027).
    expect(byTable.get('shops')).toEqual([
      'shops_audit',
      'shops_initial_version',
      // Migration 0014: a shop that still holds stock is not retired (SC049).
      'shops_retire_stock',
      'shops_rules',
      'shops_version',
    ]);
    expect(byTable.get('revenue_lines')).toEqual([
      'revenue_lines_audit',
      'revenue_lines_initial_version',
      'revenue_lines_rules',
      // Migration 0018 (shop access).
      'revenue_lines_shop_access',
      'revenue_lines_shop_trading',
      'revenue_lines_version',
    ]);

    // Migration 0032. A list like brands: audited and versioned.
    // Migration 0023: a person's pay terms, account and shops are the owner's.
    expect(byTable.get('staff')).toEqual([
      'staff_audit',
      'staff_initial_version',
      'staff_pay_terms',
      'staff_version',
    ]);

    // Migration 0033. Lists too: audited and versioned.
    expect(byTable.get('payees')).toEqual([
      'payees_audit',
      'payees_initial_version',
      'payees_version',
    ]);
    // Migration 0023: who works where is audited and versioned, and only
    // someone who works at the shop says a person works there.
    expect(byTable.get('staff_shops')).toEqual([
      'staff_shops_audit',
      'staff_shops_initial_version',
      'staff_shops_shop_access',
      'staff_shops_version',
    ]);
    expect(byTable.get('payee_categories')).toEqual([
      'payee_categories_audit',
      'payee_categories_initial_version',
      'payee_categories_version',
    ]);

    // Migration 0031 left a loan out of the closed-period guard as "not
    // revenue"; migration 0003 covers every dated entry, loans included.
    expect(byTable.get('cash_loans')).toEqual([
      'cash_loans_audit',
      'cash_loans_closed_period',
      'cash_loans_entry_date',
      'cash_loans_feature',
      'cash_loans_initial_version',
      // Migration 0002: a loan keeps its shop, and a write-off is final.
      'cash_loans_links_fixed',
      'cash_loans_no_delete',
      'cash_loans_repayment_guard',
      'cash_loans_shop_access',
      'cash_loans_shop_trading',
      'cash_loans_version',
      'cash_loans_write_off_final',
    ]);
    expect(byTable.get('loan_repayments')).toEqual([
      'loan_repayments_audit',
      'loan_repayments_closed_period',
      'loan_repayments_entry_date',
      'loan_repayments_feature',
      'loan_repayments_initial_version',
      // Migration 0002: a repayment keeps its shop and its loan.
      'loan_repayments_links_fixed',
      'loan_repayments_no_delete',
      'loan_repayments_not_overpaid',
      'loan_repayments_shop_access',
      'loan_repayments_shop_trading',
      'loan_repayments_version',
    ]);

    // Switched-off features take no new entries (SC033), and
    // the settings keep Credit with Products & stock (SC034) and on while
    // money is owed (SC035), as Loans too.
    for (const table of ['pack_receipts', 'deferred_sales', 'deferred_payments']) {
      expect(byTable.get(table)).toContain(`${table}_feature`);
    }
    expect(byTable.get('business_settings')).toContain('business_settings_rules_features');

    // A pack receipt's brand, name and size follow its
    // product and size, as a sale's do (SC020).
    expect(byTable.get('pack_receipts')).toContain('pack_receipts_follow_product');
    // Migration 0003: closed periods cover credit sales and pack receipts, and
    // a credit write-off is an administrator's.
    expect(byTable.get('pack_receipts')).toContain('pack_receipts_closed_period');
    expect(byTable.get('deferred_sales')).toContain('deferred_sales_closed_period');
    // Migration 0004, on the dated tables this test does not list in full.
    for (const table of ['pack_receipts', 'deferred_sales', 'deferred_payments']) {
      expect(byTable.get(table)).toContain(`${table}_entry_date`);
    }
    expect(byTable.get('deferred_sales')).toContain('deferred_sales_write_off_role');
  });

  it('defines the trigger functions the migrations depend on', async () => {
    const { rows } = await pool.query<{ proname: string }>(
      // btree_gist installs its own functions into public, so extension-owned
      // objects are excluded to leave only what the migrations created.
      `SELECT proname FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname='public'
         AND NOT EXISTS (
           SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e'
         )
       ORDER BY proname`,
    );
    expect(rows.map((r) => r.proname)).toEqual(
      [
        'block_activity_mutation',
        'block_audit_mutation',
        'block_auth_event_mutation',
        'block_hard_delete',
        'bump_row_version',
        // Migration 0048: the business's day, which may end after midnight.
        'business_day_at',
        'business_today',
        // Migration 0035: bank balances, the owner's alone.
        'bank_link_access',
        'block_bank_balance_change',
        'enforce_bank_account',
        'enforce_bank_link',
        'enforce_bank_owner',
        // Migration 0036: Claude keys, the owner's alone.
        'check_claude_key_shops',
        'claude_key_check',
        'enforce_claude_key_change',
        'enforce_claude_key_owner',
        'enforce_claude_key_shop',
        'prepare_claude_key',
        // Migration 0037: drafts an assistant proposes.
        'enforce_claude_draft_change',
        'prepare_claude_draft',
        'current_actor_id',
        'current_actor_role',
        'record_audit',
        'redact_sensitive',
        'enforce_closed_period',
        'enforce_counter_lines_total',
        'enforce_deferred_payment',
        'enforce_deferred_sale_change',
        // Migration 0031: cash loans.
        'enforce_bad_debt_unchanged',
        'enforce_cash_loan_change',
        'enforce_loan_repayment',
        // Migration 0032: salary names who it paid, and only salary does.
        'enforce_expense_staff',
        // Migration 0033: any other expense names who it paid.
        'enforce_expense_payee',
        'enforce_last_owner',
        // Migrations 0034 and 0001: stock on hand, worked out, in the
        // product's unit; never below zero; a sale's brand, name and size
        // follow its product and size; and a type's unit is fixed once used.
        'product_on_hand',
        'enforce_product_stock',
        'sale_follows_product',
        'enforce_product_type',
        'add_count_type_size',
        'enforce_product_size',
        'enforce_product_type_fixed',
        'enforce_movement_unit',
        // Business settings, the owner's alone; currency and
        // grams per ounce fixed once used; logos only ever added.
        'enforce_business_settings',
        'enforce_business_logo',
        'business_money_recorded',
        'business_weights_recorded',
        // Migration 0006: milligrams in a weight unit, at the business ounce,
        // to price goods sold by weight.
        'weight_unit_milligrams',
        // Migration 0008: invoices numbered from the business's one series,
        // and kept in agreement with their lines.
        'enforce_invoice',
        'check_invoice_lines',
        'invoice_lines_agree',
        // Migration 0013: an invoice's parties as printed, copied when it is issued.
        'invoice_seller',
        'invoice_bill_to',
        'issue_invoice_row',
        'enforce_line_invoice_fixed',
        // Migration 0009: variants, each with its own stock; a line of a
        // product with variants names one.
        'variant_on_hand',
        'enforce_product_variant',
        'line_follows_variant',
        // Migration 0010: stock per shop, and transfers between shops.
        'shop_on_hand',
        'enforce_stock_transfer',
        // Migration 0014: a shop that still holds stock is not retired.
        'enforce_shop_retire_stock',
        // Migration 0015: the running totals stock is read from.
        'maintain_stock_balance',
        // Migration 0016: sales tax rates are the owner's.
        'enforce_tax_rate',
        // Migration 0027: saved prices, and discounts worked out in cents.
        'enforce_product_price',
        'price_line_discount',
        // Migration 0029: returns, their refunds and the stock they put back.
        'credit_returned',
        'enforce_sale_return',
        'restock_sale_return',
        'sale_cash_back',
        'enforce_return_movement',
        'enforce_line_returns',
        // Migration 0030: adjustment reasons, and stocktakes.
        'enforce_adjustment_reason',
        'stocktake_fixed',
        'count_stocktake_line',
        // Migration 0049: sales from a count.
        'check_count_entry',
        'enforce_count_sale',
        // Migration 0031: which categories buy stock is the owner's.
        'enforce_category_stock',
        // Migration 0042: which categories are not a cost is the owner's.
        'enforce_category_outside_profit',
        // Migration 0044: money in that is not revenue.
        'enforce_money_in',
        // Migration 0045: a product's cost by day.
        'product_cost_on',
        'record_product_cost',
        // Migration 0046: a counter entry keeps its line's tax rate.
        'stamp_counter_line_tax',
        // Migration 0050: a product sale keeps its type's tax.
        'stamp_product_sale_tax',
        // Migration 0052: which measure a unit is of, weight or volume.
        'measure_unit_kind',
        // Migration 0047: a till check is made once a day and is fixed.
        'enforce_till_check',
        // Migration 0032: supplier bills and their payments.
        'bill_paid',
        'enforce_supplier_bill',
        'enforce_bill_payment',
        // Migration 0033: repeating bills, their periods and skips.
        'bill_schedule_period',
        'bill_schedule_has_period',
        'enforce_bill_schedule',
        'enforce_scheduled_bill',
        'enforce_bill_schedule_skip',
        // Migration 0018: staff kept to their own shops.
        'user_may_work_in',
        'actor_may_work_in',
        'enforce_shop_access',
        'enforce_session_shop',
        'admin_set_user_shops',
        // Migration 0019: sign-in limits per address, and per account at an
        // address, read from auth_events.
        'sign_in_counted',
        'sign_in_reset_at',
        'account_locked_until',
        'address_locked_until',
        'account_locked_anywhere_until',
        // Migration 0020: two-step sign-in.
        'has_two_step',
        'enforce_session_second_step',
        'enforce_two_step_secret',
        'enforce_recovery_code',
        'enforce_sign_in_challenge',
        // Migration 0021: how often a password reset may be emailed.
        'password_reset_allowed',
        // Shops and their lines are the owner's; a retired
        // shop takes no new entries; the bad-debt category is found by a flag.
        'actor_may_manage_shops',
        'enforce_shop_rules',
        'enforce_revenue_line_rules',
        'enforce_shop_trading',
        'enforce_category_pay',
        // Staff profiles: pay terms are the owner's, and salary names
        // someone who works in the shop.
        'staff_works_in',
        'enforce_staff_pay_terms',
        'enforce_expense_staff_shop',
        // Advances on pay.
        'staff_advance_owed',
        'enforce_advance_owner',
        'enforce_advance_balance',
        'enforce_category_system_key',
        // First-run setup, behind its one-time code.
        'setup_check_code',
        'setup_create_owner',
        // Feature switches.
        'feature_enabled',
        'credit_balance_open',
        'loan_balance_open',
        'enforce_business_features',
        'enforce_feature_enabled',
        // Added by migration 0018: version is a value the database owns, so
        // its initial value is pinned the same way bump_row_version owns the
        // increments. A column-level REVOKE could not have done it.
        'force_initial_version',
        // Added by migration 0016: the narrow way back in after 0015 revoked
        // INSERT and UPDATE on app_users from the runtime role.
        'actor_is_owner',
        'actor_may_suspend',
        'admin_create_user',
        'admin_set_user_role',
        'admin_set_user_status',
        // Migration 0002: what an entry belongs to is fixed, a write-off is
        // final, and closed periods are an administrator's.
        'enforce_fixed_links',
        'enforce_write_off_final',
        'enforce_closed_period_rules',
        // Migration 0003.
        'enforce_credit_write_off',
        // Migration 0004: an entry cannot be dated far in the future.
        'entry_days_ahead',
        // Migration 0039: the earliest day an entry may take.
        'entry_earliest_date',
        'enforce_entry_date',
        // Migration 0040: the one rule for a nearly full disk.
        'storage_low',
        // Migration 0055: updates asked for in Settings.
        'prepare_update_request',
        'enforce_update_request',
      ].sort(),
    );
  });

  it('records the audit writer as SECURITY DEFINER so it can outrank the caller', async () => {
    const { rows } = await pool.query<{ prosecdef: boolean }>(
      `SELECT prosecdef FROM pg_proc WHERE proname='record_audit'`,
    );
    expect(rows[0]!.prosecdef).toBe(true);
  });

  it('pins search_path on every SECURITY DEFINER function', async () => {
    // A definer function resolving names through the caller's search_path can
    // be made to call something other than what its author wrote. Asserting the
    // rule rather than one function means the next one cannot omit it.
    const { rows } = await pool.query<{ proname: string; settings: string | null }>(
      `SELECT p.proname, array_to_string(p.proconfig, ', ') AS settings
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosecdef
          AND NOT EXISTS (
            SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e'
          )
        ORDER BY p.proname`,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const fn of rows) {
      expect(fn.settings ?? '').toContain('search_path=');
    }
  });

  it('keeps the partial uniqueness rules that allow voided rows to be replaced', async () => {
    const { rows } = await pool.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes
       WHERE schemaname='public' AND indexname='daily_revenue_shop_date_uq'`,
    );
    expect(rows[0]!.indexdef).toMatch(/UNIQUE/);
    expect(rows[0]!.indexdef).toMatch(/WHERE \(voided_at IS NULL\)/);
  });

  it('stores money as integer cents, never floating point', async () => {
    const { rows } = await pool.query<{
      table_name: string;
      column_name: string;
      data_type: string;
    }>(
      `SELECT table_name, column_name, data_type FROM information_schema.columns
       WHERE table_schema='public' AND column_name LIKE '%_cents'
       ORDER BY table_name, column_name`,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.data_type).toBe('bigint');
    }
  });

  it('stores amounts of stock as exact decimals, in grams or units', async () => {
    const { rows } = await pool.query<{
      table_name: string;
      column_name: string;
      data_type: string;
      numeric_precision: number;
      numeric_scale: number;
    }>(
      `SELECT table_name, column_name, data_type, numeric_precision, numeric_scale
         FROM information_schema.columns
        WHERE table_schema='public'
          AND (table_name, column_name) IN (('bulk_sales', 'size_amount'),
                                            ('deferred_sales', 'size_amount'),
                                            ('pack_receipts', 'size_amount'),
                                            ('product_sizes', 'amount'),
                                            ('stock_movements', 'amount'))
        ORDER BY table_name`,
    );
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      // Widened from (10, 3) by migration 0005: a wholesaler's delivery is
      // more than ten tonnes. Still to the milligram.
      expect(row).toMatchObject({ data_type: 'numeric', numeric_precision: 14, numeric_scale: 3 });
    }
  });

  it('keeps business dates as DATE and event times as TIMESTAMPTZ', async () => {
    const { rows } = await pool.query<{ column_name: string; data_type: string }>(
      `SELECT column_name, data_type FROM information_schema.columns
       WHERE table_schema='public' AND table_name='daily_revenue'
         AND column_name IN ('business_date','created_at','updated_at')
       ORDER BY column_name`,
    );
    expect(rows).toEqual([
      { column_name: 'business_date', data_type: 'date' },
      { column_name: 'created_at', data_type: 'timestamp with time zone' },
      { column_name: 'updated_at', data_type: 'timestamp with time zone' },
    ]);
  });
});

describe('migration journal', () => {
  it('has applied every migration in the repository', async () => {
    // Read the journal rather than hard-coding a count, so adding a migration
    // does not require editing this test to keep it meaningful.
    const journal = JSON.parse(
      await readFile(new URL('../../drizzle/meta/_journal.json', import.meta.url), 'utf8'),
    ) as { entries: unknown[] };

    const { rows } = await pool.query<{ count: string }>(
      'SELECT count(*) FROM drizzle.__drizzle_migrations',
    );
    expect(Number(rows[0]!.count)).toBe(journal.entries.length);
  });
});

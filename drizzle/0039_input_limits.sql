-- Input limits (2026-12-18), from the input validation audit.
--
--   *_text_len        every text a person types is held to the length the
--                     forms allow: notes 2,000, void and write-off reasons
--                     500, list names 200, size labels 50, counter line
--                     names 60, email 320, display name 120. The forms
--                     already refused longer text; now the database does too.
--   *_money_max       no amount, price, cost or line total above
--                     1,000,000,000.00 (MAX_MONEY_CENTS in lib/money.ts). An
--                     invoice charge line once got past the app's check and
--                     broke the Reports totals for its range.
--   enforce_entry_date
--                     an entry is dated no earlier than the setting
--                     statcat.entry_earliest_date, 2000-01-01 unless an
--                     install sets it (SC080), as entries are dated at most
--                     statcat.entry_days_ahead days ahead (SC040). A year
--                     typed as 0202 for 2026 was saved, then stretched every
--                     "since the first entry" report back to it. Rows already
--                     stored keep their dates; only a new or re-dated row is
--                     checked. To allow older entries on one install:
--                       ALTER DATABASE <name> SET statcat.entry_earliest_date = '1990-01-01';
--   prepare_claude_draft
--                     a drafted expense is held to the same earliest day.

ALTER TABLE "app_users" ADD CONSTRAINT "app_users_text_len" CHECK (char_length("app_users"."email") <= 320 and ("app_users"."display_name" is null or char_length("app_users"."display_name") <= 120));--> statement-breakpoint
ALTER TABLE "bill_schedules" ADD CONSTRAINT "bill_schedules_text_len" CHECK (("bill_schedules"."notes" is null or char_length("bill_schedules"."notes") <= 2000));--> statement-breakpoint
ALTER TABLE "bill_schedules" ADD CONSTRAINT "bill_schedules_money_max" CHECK (("bill_schedules"."amount_cents" is null or "bill_schedules"."amount_cents" <= 100000000000));--> statement-breakpoint
ALTER TABLE "brands" ADD CONSTRAINT "brands_text_len" CHECK (char_length("brands"."name") <= 200);--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD CONSTRAINT "bulk_sales_text_len" CHECK (("bulk_sales"."void_reason" is null or char_length("bulk_sales"."void_reason") <= 500));--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD CONSTRAINT "bulk_sales_money_max" CHECK (("bulk_sales"."unit_price_cents" is null or "bulk_sales"."unit_price_cents" <= 100000000000) and ("bulk_sales"."price_per_unit_cents" is null or "bulk_sales"."price_per_unit_cents" <= 100000000000) and "bulk_sales"."quantity"::numeric * "bulk_sales"."unit_price_cents" <= 100000000000);--> statement-breakpoint
ALTER TABLE "buyers" ADD CONSTRAINT "buyers_text_len" CHECK (char_length("buyers"."name") <= 200);--> statement-breakpoint
ALTER TABLE "cash_loans" ADD CONSTRAINT "cash_loans_text_len" CHECK (("cash_loans"."notes" is null or char_length("cash_loans"."notes") <= 2000) and ("cash_loans"."void_reason" is null or char_length("cash_loans"."void_reason") <= 500) and ("cash_loans"."write_off_reason" is null or char_length("cash_loans"."write_off_reason") <= 500));--> statement-breakpoint
ALTER TABLE "cash_loans" ADD CONSTRAINT "cash_loans_money_max" CHECK (("cash_loans"."principal_cents" is null or "cash_loans"."principal_cents" <= 100000000000) and ("cash_loans"."interest_cents" is null or "cash_loans"."interest_cents" <= 100000000000));--> statement-breakpoint
ALTER TABLE "closed_periods" ADD CONSTRAINT "closed_periods_text_len" CHECK (("closed_periods"."note" is null or char_length("closed_periods"."note") <= 2000));--> statement-breakpoint
ALTER TABLE "daily_revenue" ADD CONSTRAINT "daily_revenue_text_len" CHECK (("daily_revenue"."notes" is null or char_length("daily_revenue"."notes") <= 2000) and ("daily_revenue"."void_reason" is null or char_length("daily_revenue"."void_reason") <= 500));--> statement-breakpoint
ALTER TABLE "daily_revenue" ADD CONSTRAINT "daily_revenue_money_max" CHECK (("daily_revenue"."amount_cents" is null or "daily_revenue"."amount_cents" <= 100000000000));--> statement-breakpoint
ALTER TABLE "deferred_payments" ADD CONSTRAINT "deferred_payments_text_len" CHECK (("deferred_payments"."notes" is null or char_length("deferred_payments"."notes") <= 2000) and ("deferred_payments"."void_reason" is null or char_length("deferred_payments"."void_reason") <= 500));--> statement-breakpoint
ALTER TABLE "deferred_payments" ADD CONSTRAINT "deferred_payments_money_max" CHECK (("deferred_payments"."amount_cents" is null or "deferred_payments"."amount_cents" <= 100000000000));--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD CONSTRAINT "deferred_sales_text_len" CHECK (("deferred_sales"."notes" is null or char_length("deferred_sales"."notes") <= 2000) and ("deferred_sales"."void_reason" is null or char_length("deferred_sales"."void_reason") <= 500) and ("deferred_sales"."write_off_reason" is null or char_length("deferred_sales"."write_off_reason") <= 500));--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD CONSTRAINT "deferred_sales_money_max" CHECK (("deferred_sales"."unit_price_cents" is null or "deferred_sales"."unit_price_cents" <= 100000000000) and ("deferred_sales"."price_per_unit_cents" is null or "deferred_sales"."price_per_unit_cents" <= 100000000000) and "deferred_sales"."quantity"::numeric * "deferred_sales"."unit_price_cents" <= 100000000000);--> statement-breakpoint
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_text_len" CHECK (char_length("expense_categories"."name") <= 200);--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_text_len" CHECK (("expenses"."notes" is null or char_length("expenses"."notes") <= 2000) and ("expenses"."void_reason" is null or char_length("expenses"."void_reason") <= 500));--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_money_max" CHECK (("expenses"."amount_cents" is null or "expenses"."amount_cents" <= 100000000000) and ("expenses"."advance_settled_cents" is null or "expenses"."advance_settled_cents" <= 100000000000) and ("expenses"."pay_rate_cents" is null or "expenses"."pay_rate_cents" <= 100000000000));--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_text_len" CHECK (("invoices"."notes" is null or char_length("invoices"."notes") <= 2000) and ("invoices"."void_reason" is null or char_length("invoices"."void_reason") <= 500));--> statement-breakpoint
ALTER TABLE "loan_repayments" ADD CONSTRAINT "loan_repayments_text_len" CHECK (("loan_repayments"."notes" is null or char_length("loan_repayments"."notes") <= 2000) and ("loan_repayments"."void_reason" is null or char_length("loan_repayments"."void_reason") <= 500));--> statement-breakpoint
ALTER TABLE "loan_repayments" ADD CONSTRAINT "loan_repayments_money_max" CHECK (("loan_repayments"."amount_cents" is null or "loan_repayments"."amount_cents" <= 100000000000));--> statement-breakpoint
ALTER TABLE "pack_receipts" ADD CONSTRAINT "pack_receipts_text_len" CHECK (("pack_receipts"."notes" is null or char_length("pack_receipts"."notes") <= 2000) and ("pack_receipts"."void_reason" is null or char_length("pack_receipts"."void_reason") <= 500));--> statement-breakpoint
ALTER TABLE "payees" ADD CONSTRAINT "payees_text_len" CHECK (char_length("payees"."name") <= 200);--> statement-breakpoint
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_money_max" CHECK (("product_prices"."price_cents" is null or "product_prices"."price_cents" <= 100000000000));--> statement-breakpoint
ALTER TABLE "product_sizes" ADD CONSTRAINT "product_sizes_text_len" CHECK (char_length("product_sizes"."label") <= 50);--> statement-breakpoint
ALTER TABLE "product_types" ADD CONSTRAINT "product_types_text_len" CHECK (char_length("product_types"."name") <= 200);--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_money_max" CHECK (("products"."cost_cents" is null or "products"."cost_cents" <= 100000000000));--> statement-breakpoint
ALTER TABLE "revenue_lines" ADD CONSTRAINT "revenue_lines_text_len" CHECK (char_length("revenue_lines"."name") <= 60);--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_text_len" CHECK (("sale_returns"."void_reason" is null or char_length("sale_returns"."void_reason") <= 500));--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_money_max" CHECK (("sale_returns"."refund_cents" is null or "sale_returns"."refund_cents" <= 100000000000));--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_text_len" CHECK (char_length("staff"."name") <= 200);--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_money_max" CHECK (("staff"."pay_cents" is null or "staff"."pay_cents" <= 100000000000));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_text_len" CHECK (("stock_movements"."notes" is null or char_length("stock_movements"."notes") <= 2000) and ("stock_movements"."void_reason" is null or char_length("stock_movements"."void_reason") <= 500));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_money_max" CHECK (("stock_movements"."cost_cents" is null or "stock_movements"."cost_cents" <= 100000000000));--> statement-breakpoint
ALTER TABLE "stocktakes" ADD CONSTRAINT "stocktakes_text_len" CHECK (("stocktakes"."notes" is null or char_length("stocktakes"."notes") <= 2000));--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_text_len" CHECK (("supplier_bills"."notes" is null or char_length("supplier_bills"."notes") <= 2000) and ("supplier_bills"."void_reason" is null or char_length("supplier_bills"."void_reason") <= 500));--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_money_max" CHECK (("supplier_bills"."amount_cents" is null or "supplier_bills"."amount_cents" <= 100000000000));--> statement-breakpoint
ALTER TABLE "varieties" ADD CONSTRAINT "varieties_text_len" CHECK (char_length("varieties"."canonical_name") <= 200);--> statement-breakpoint
CREATE FUNCTION public.entry_earliest_date() RETURNS date
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  raw text := nullif(btrim(current_setting('statcat.entry_earliest_date', true)), '');
BEGIN
  IF raw IS NULL THEN
    RETURN DATE '2000-01-01';
  END IF;
  IF raw !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    RAISE EXCEPTION 'statcat.entry_earliest_date must be a date as YYYY-MM-DD, not "%".', raw;
  END IF;
  RETURN raw::date;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.enforce_entry_date() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  today date;
  latest date;
  earliest date;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.business_date IS NOT DISTINCT FROM OLD.business_date THEN
    RETURN NEW;
  END IF;

  -- Today where the business is; UTC until its settings are saved.
  today := (now() AT TIME ZONE coalesce(
    (SELECT timezone FROM business_settings WHERE id = 1), 'UTC'))::date;
  latest := today + entry_days_ahead();

  IF NEW.business_date > latest THEN
    RAISE EXCEPTION
      'Business date % is too far ahead: the latest date an entry can take today is %.',
      NEW.business_date, latest
      USING ERRCODE = 'SC040';
  END IF;

  earliest := entry_earliest_date();
  IF NEW.business_date < earliest THEN
    RAISE EXCEPTION
      'Business date % is too early: the earliest date an entry can take is %.',
      NEW.business_date, earliest
      USING ERRCODE = 'SC080';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.prepare_claude_draft() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  k record;
  category bigint;
  today date;
  latest date;
BEGIN
  NEW.created_at := now();
  NEW.updated_at := now();
  NEW.expires_at := now() + interval '48 hours';
  IF NEW.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'A draft is not made closed.' USING ERRCODE = 'SC078';
  END IF;
  SELECT made_by, scopes, all_shops, revoked_at, expires_at INTO k
    FROM claude_keys WHERE id = NEW.key_id;
  IF NOT FOUND OR k.revoked_at IS NOT NULL OR k.expires_at <= now()
     OR NOT EXISTS (SELECT 1 FROM app_users
                     WHERE id = k.made_by AND role = 'owner' AND status = 'active') THEN
    RAISE EXCEPTION 'That key is not in force, so it cannot draft.' USING ERRCODE = 'SC079';
  END IF;
  IF NOT ('drafts' = ANY (k.scopes)) THEN
    RAISE EXCEPTION 'That key cannot draft. The owner can make a key that does.' USING ERRCODE = 'SC079';
  END IF;
  IF NEW.made_by IS DISTINCT FROM k.made_by
     OR (current_user = 'statcat_app' AND NEW.made_by IS DISTINCT FROM current_actor_id()) THEN
    RAISE EXCEPTION 'A draft is made as the owner whose key proposed it.' USING ERRCODE = 'SC079';
  END IF;
  IF NOT user_may_work_in(k.made_by, NEW.shop_id)
     OR NOT (k.all_shops OR EXISTS (SELECT 1 FROM claude_key_shops
                                     WHERE key_id = NEW.key_id AND shop_id = NEW.shop_id)) THEN
    RAISE EXCEPTION 'That key does not read shop %, so it cannot draft there.', NEW.shop_id
      USING ERRCODE = 'SC079';
  END IF;
  -- Keyed by the key, so two drafts at once cannot both slip under the limit.
  PERFORM pg_advisory_xact_lock(hashtext('claude_drafts'), NEW.key_id::int);
  IF (SELECT count(*) FROM claude_drafts
       WHERE key_id = NEW.key_id AND closed_at IS NULL AND expires_at > now()) >= 50 THEN
    RAISE EXCEPTION 'That key already has 50 drafts waiting. Confirm or discard some first.'
      USING ERRCODE = 'SC079';
  END IF;
  IF NEW.kind = 'expense' THEN
    category := CASE WHEN NEW.proposal->>'categoryId' ~ '^[0-9]{1,18}$'
                     THEN (NEW.proposal->>'categoryId')::bigint END;
    IF category IS NULL OR NOT EXISTS (SELECT 1 FROM expense_categories WHERE id = category) THEN
      RAISE EXCEPTION 'A drafted expense names a category.' USING ERRCODE = 'SC079';
    END IF;
    IF EXISTS (SELECT 1 FROM expense_categories WHERE id = category AND pays_staff) THEN
      RAISE EXCEPTION 'Pay is never drafted: record it on the Pay page.' USING ERRCODE = 'SC079';
    END IF;
    -- The day an entry may take (SC040), checked here so the assistant hears
    -- it rather than the person who opens the draft.
    IF coalesce(NEW.proposal->>'businessDate', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
      RAISE EXCEPTION 'A drafted expense names its day, as YYYY-MM-DD.' USING ERRCODE = 'SC079';
    END IF;
    today := (now() AT TIME ZONE coalesce(
      (SELECT timezone FROM business_settings WHERE id = 1), 'UTC'))::date;
    latest := today + entry_days_ahead();
    IF (NEW.proposal->>'businessDate')::date > latest THEN
      RAISE EXCEPTION 'A drafted expense can be dated % at the latest today.', latest
        USING ERRCODE = 'SC079';
    END IF;
    -- Nor before the earliest day an entry may take (SC080).
    IF (NEW.proposal->>'businessDate')::date < entry_earliest_date() THEN
      RAISE EXCEPTION 'A drafted expense can be dated % at the earliest.', entry_earliest_date()
        USING ERRCODE = 'SC079';
    END IF;
  ELSIF NEW.entry_kind = 'expense' AND EXISTS (
          SELECT 1 FROM expenses e JOIN expense_categories c ON c.id = e.category_id
           WHERE e.id = NEW.entry_id AND c.pays_staff) THEN
    RAISE EXCEPTION 'Pay is never drafted: correct it on the expense itself.' USING ERRCODE = 'SC079';
  END IF;
  -- Nor does a correction turn another expense into pay.
  IF NEW.kind = 'correct' AND NEW.entry_kind = 'expense'
     AND NEW.proposal->>'categoryId' ~ '^[0-9]{1,18}$'
     AND EXISTS (SELECT 1 FROM expense_categories
                  WHERE id = (NEW.proposal->>'categoryId')::bigint AND pays_staff) THEN
    RAISE EXCEPTION 'Pay is never drafted: a correction cannot move an expense into a pay category.'
      USING ERRCODE = 'SC079';
  END IF;
  RETURN NEW;
END;
$$;

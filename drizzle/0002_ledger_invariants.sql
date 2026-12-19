-- Ledger rules the pre-release review found the database was not holding on
-- its own. Each was enforced by the application, which is the half that fails
-- when the application is mistaken. tests/integration/ledger-invariants.test.ts
-- breaks each one with direct SQL as the application role.
--
--   SC036  What an entry belongs to is fixed: its shop, and the loan, credit
--          sale or day a repayment, payment or counter line belongs to. A
--          change could move a repayment off a written-off loan (escaping
--          SC009), leave a sale's payments in another shop, or move a
--          closed-period entry to another shop (escaping SC001, which checked
--          the old date but not the old shop). Nothing in the app moves one.
--   SC037  A write-off is final. It could be undone, the written-off loan
--          voided (leaving its bad-debt expense counted, SC013 kept it), or
--          the amounts changed after the loss was booked; and a written-off
--          credit sale still took payments. Its payments are now fixed, as a
--          written-off loan's repayments are (SC009). A merge may still move
--          either to another buyer.
--   SC038  Closing and reopening a period is an administrator's or the
--          owner's, a closed period keeps its shop and range, and a reopened
--          period stays reopened (close the range again instead).
--
-- Also: demoting or suspending an owner takes a lock, so two owners changed
-- at once cannot each count the other and leave none; and every function
-- fixes its search_path, so a temporary table cannot stand in for a real one
-- inside a trigger.

-- --- SC036: what an entry belongs to ----------------------------------------
CREATE FUNCTION public.enforce_fixed_links() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  col text;
  before_row jsonb := to_jsonb(OLD);
  after_row jsonb := to_jsonb(NEW);
BEGIN
  -- The columns are the trigger's arguments.
  FOREACH col IN ARRAY TG_ARGV LOOP
    IF after_row -> col IS DISTINCT FROM before_row -> col THEN
      RAISE EXCEPTION '% % keeps its %; void it and record a new entry instead.',
        TG_TABLE_NAME, OLD.id, col
        USING ERRCODE = 'SC036';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER daily_revenue_links_fixed BEFORE UPDATE OF shop_id ON public.daily_revenue FOR EACH ROW EXECUTE FUNCTION public.enforce_fixed_links('shop_id');
--> statement-breakpoint
CREATE TRIGGER counter_revenue_lines_links_fixed BEFORE UPDATE OF shop_id, daily_revenue_id, line_id ON public.counter_revenue_lines FOR EACH ROW EXECUTE FUNCTION public.enforce_fixed_links('shop_id', 'daily_revenue_id', 'line_id');
--> statement-breakpoint
CREATE TRIGGER expenses_links_fixed BEFORE UPDATE OF shop_id ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.enforce_fixed_links('shop_id');
--> statement-breakpoint
CREATE TRIGGER bulk_sales_links_fixed BEFORE UPDATE OF shop_id ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_fixed_links('shop_id');
--> statement-breakpoint
CREATE TRIGGER pack_receipts_links_fixed BEFORE UPDATE OF shop_id ON public.pack_receipts FOR EACH ROW EXECUTE FUNCTION public.enforce_fixed_links('shop_id');
--> statement-breakpoint
CREATE TRIGGER stock_movements_links_fixed BEFORE UPDATE OF shop_id ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.enforce_fixed_links('shop_id');
--> statement-breakpoint
CREATE TRIGGER deferred_sales_links_fixed BEFORE UPDATE OF shop_id ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_fixed_links('shop_id');
--> statement-breakpoint
CREATE TRIGGER deferred_payments_links_fixed BEFORE UPDATE OF shop_id, deferred_sale_id ON public.deferred_payments FOR EACH ROW EXECUTE FUNCTION public.enforce_fixed_links('shop_id', 'deferred_sale_id');
--> statement-breakpoint
CREATE TRIGGER cash_loans_links_fixed BEFORE UPDATE OF shop_id ON public.cash_loans FOR EACH ROW EXECUTE FUNCTION public.enforce_fixed_links('shop_id');
--> statement-breakpoint
CREATE TRIGGER loan_repayments_links_fixed BEFORE UPDATE OF shop_id, cash_loan_id ON public.loan_repayments FOR EACH ROW EXECUTE FUNCTION public.enforce_fixed_links('shop_id', 'cash_loan_id');
--> statement-breakpoint

-- --- SC037: a write-off is final ---------------------------------------------
-- The columns kept as they were at the write-off are the trigger's arguments.
CREATE FUNCTION public.enforce_write_off_final() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  col text;
  before_row jsonb := to_jsonb(OLD);
  after_row jsonb := to_jsonb(NEW);
BEGIN
  IF OLD.written_off_at IS NULL THEN
    IF NEW.written_off_at IS NOT NULL AND OLD.voided_at IS NOT NULL THEN
      RAISE EXCEPTION '% % has been voided, so it cannot be written off.', TG_TABLE_NAME, OLD.id
        USING ERRCODE = 'SC037';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.written_off_at IS DISTINCT FROM OLD.written_off_at
     OR NEW.write_off_reason IS DISTINCT FROM OLD.write_off_reason
     OR NEW.voided_at IS DISTINCT FROM OLD.voided_at THEN
    RAISE EXCEPTION '% % has been written off; the write-off cannot be undone, and it cannot be voided.',
      TG_TABLE_NAME, OLD.id
      USING ERRCODE = 'SC037';
  END IF;
  FOREACH col IN ARRAY TG_ARGV LOOP
    IF after_row -> col IS DISTINCT FROM before_row -> col THEN
      RAISE EXCEPTION '% % has been written off, so its % is fixed.', TG_TABLE_NAME, OLD.id, col
        USING ERRCODE = 'SC037';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER cash_loans_write_off_final BEFORE UPDATE ON public.cash_loans FOR EACH ROW EXECUTE FUNCTION public.enforce_write_off_final('business_date', 'principal_cents', 'interest_cents');
--> statement-breakpoint
CREATE TRIGGER deferred_sales_write_off_final BEFORE UPDATE ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_write_off_final('business_date', 'product_id', 'size_id', 'quantity', 'unit_price_cents');
--> statement-breakpoint
-- As before, plus SC037: a written-off sale takes no payment, and the payments
-- it had are fixed, because the amount written off is what they left unpaid.
CREATE OR REPLACE FUNCTION public.enforce_deferred_payment() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  sale_total  bigint;
  sale_voided timestamptz;
  sale_written timestamptz;
  sale_shop   bigint;
  already_paid bigint;
BEGIN
  SELECT total_cents, voided_at, written_off_at, shop_id
    INTO sale_total, sale_voided, sale_written, sale_shop
  FROM deferred_sales WHERE id = NEW.deferred_sale_id
  FOR UPDATE;

  IF sale_total IS NULL THEN
    RAISE EXCEPTION 'Deferred sale % does not exist.', NEW.deferred_sale_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF sale_written IS NOT NULL THEN
    RAISE EXCEPTION 'Deferred sale % has been written off; its payments are fixed.',
      NEW.deferred_sale_id
      USING ERRCODE = 'SC037';
  END IF;

  -- Voiding a payment only ever reduces what was paid.
  IF TG_OP = 'UPDATE' AND NEW.voided_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.shop_id <> sale_shop THEN
    RAISE EXCEPTION 'Payment shop % does not match sale % (shop %).',
      NEW.shop_id, NEW.deferred_sale_id, sale_shop
      USING ERRCODE = 'SC005';
  END IF;

  IF sale_voided IS NOT NULL THEN
    RAISE EXCEPTION 'Deferred sale % has been voided and cannot take a payment.',
      NEW.deferred_sale_id
      USING ERRCODE = 'SC003';
  END IF;

  SELECT coalesce(sum(amount_cents), 0) INTO already_paid
  FROM deferred_payments
  WHERE deferred_sale_id = NEW.deferred_sale_id
    AND voided_at IS NULL
    AND id <> NEW.id;

  IF already_paid + NEW.amount_cents > sale_total THEN
    RAISE EXCEPTION
      'Payment of % would exceed the % owed on sale % (% already paid).',
      NEW.amount_cents, sale_total, NEW.deferred_sale_id, already_paid
      USING ERRCODE = 'SC002';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- --- SC038: closed periods ----------------------------------------------------
CREATE FUNCTION public.enforce_closed_period_rules() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  -- The schema owner's own connection (migrations, scripts) names no actor
  -- and is allowed, as it is for shops.
  IF current_user = 'statcat_app' AND current_actor_role() NOT IN ('admin', 'owner') THEN
    RAISE EXCEPTION 'Only an administrator or the owner can close or reopen a period.'
      USING ERRCODE = 'SC038';
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.closed_by := coalesce(current_actor_id(), NEW.closed_by);
    RETURN NEW;
  END IF;

  IF NEW.shop_id IS DISTINCT FROM OLD.shop_id
     OR NEW.period_start IS DISTINCT FROM OLD.period_start
     OR NEW.period_end IS DISTINCT FROM OLD.period_end
     OR NEW.closed_at IS DISTINCT FROM OLD.closed_at
     OR NEW.closed_by IS DISTINCT FROM OLD.closed_by THEN
    RAISE EXCEPTION 'Closed period % keeps its shop and range; reopen it and close another.', OLD.id
      USING ERRCODE = 'SC038';
  END IF;

  IF OLD.reopened_at IS NOT NULL THEN
    IF NEW.reopened_at IS DISTINCT FROM OLD.reopened_at
       OR NEW.reopened_by IS DISTINCT FROM OLD.reopened_by THEN
      RAISE EXCEPTION 'Closed period % was reopened; close the range again instead.', OLD.id
        USING ERRCODE = 'SC038';
    END IF;
  ELSIF NEW.reopened_at IS NOT NULL THEN
    NEW.reopened_by := coalesce(current_actor_id(), NEW.reopened_by);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER closed_periods_rules BEFORE INSERT OR UPDATE ON public.closed_periods FOR EACH ROW EXECUTE FUNCTION public.enforce_closed_period_rules();
--> statement-breakpoint

-- --- The last active owner ---------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_last_owner() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  others integer;
BEGIN
  -- Only a row that is currently an active owner can remove the last one.
  IF OLD.role <> 'owner' OR OLD.status <> 'active' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.role = 'owner' AND NEW.status = 'active' THEN
    RETURN NEW;
  END IF;

  -- Serialises every change that removes an active owner, so two made at
  -- once cannot each count the other and leave none. The count below runs
  -- after the lock, so it sees what the first one committed.
  PERFORM pg_advisory_xact_lock(hashtext('statcat.app_users.owners'));

  SELECT count(*) INTO others
  FROM app_users
  WHERE role = 'owner' AND status = 'active' AND id <> OLD.id;

  IF others = 0 THEN
    RAISE EXCEPTION
      'This is the only active owner; promote another account before changing this one.'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;
--> statement-breakpoint

-- --- search_path ---------------------------------------------------------------
-- The functions written before this rule ran with the caller's search_path,
-- in which a session's temporary tables come first: a temporary
-- loan_repayments could stand in for the real one inside
-- enforce_cash_loan_change. Every function of this schema's own (not an
-- extension's) now names its own, with pg_temp last.
DO $$
DECLARE
  fn regprocedure;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure
      FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace
       AND p.prokind = 'f'
       AND NOT EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
                          AND d.deptype = 'e')
       AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) AS setting
                        WHERE setting LIKE 'search_path=%')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path TO public, pg_temp', fn);
  END LOOP;
END;
$$;

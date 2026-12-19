-- Statcat baseline schema.
--
-- The whole schema a fresh install starts from, in one migration, taken from
-- the database the earlier development migrations produced so nothing was
-- retyped. It holds the tables lib/db/schema.ts describes (CI regenerates the
-- snapshot from that file and fails if the two disagree), and what drizzle-kit
-- cannot express: the application role and its grants, generated search
-- columns, exclusion constraints, trigger functions, triggers and views. Those
-- carry the invariants the database holds on its own: no hard deletes, the
-- audit trail, closed periods, versioning, shop isolation, counter lines
-- summing to the day, salary and payee rules, product units fixed once used,
-- stock that never goes negative, owner-only settings and shops, retired
-- shops, first-run setup and feature switches. Each refusal carries an SCxxx
-- error code, which lib/revenue/errors.ts turns into a sentence.
--
-- It creates no shops, no lines, no accounts and no reference lists: an owner
-- makes those in the app. The one row it ships is the inactive, system "Bad
-- debt" expense category, which a loan write-off files its loss under.
--
-- No password is set here. The database init script sets the application
-- role's password from APP_DB_PASSWORD (ops/postgres/init/10-app-role.sh).
--
-- Released migrations never change: tests/unit/released-migrations.test.ts
-- holds every file a release shipped to the hash it shipped with. A change to
-- the schema is a new migration after this one.

-- --- Application role --------------------------------------------------------
--
-- The application connects as statcat_app, never as the schema owner. It
-- holds no DELETE on any table, so the no-hard-delete rule survives a bug in
-- application code, and it cannot write the audit trail: audit rows arrive
-- through SECURITY DEFINER triggers running with the owner's rights.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'statcat_app') THEN
    -- No password, so the role cannot connect until one is set deliberately.
    CREATE ROLE statcat_app LOGIN;
  END IF;
END;
$$;
--> statement-breakpoint
-- GRANT ... ON DATABASE needs a literal name, so it is resolved at run time.
DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO statcat_app', current_database());
END;
$$;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;
--> statement-breakpoint
-- Some functions call others defined after them, so their bodies are checked
-- when first run rather than now.
SET LOCAL check_function_bodies = off;
--> statement-breakpoint
CREATE TYPE public.app_role AS ENUM (
    'member',
    'admin',
    'owner'
);
--> statement-breakpoint
CREATE TYPE public.app_user_status AS ENUM (
    'active',
    'inactive'
);
--> statement-breakpoint
CREATE TYPE public.audit_operation AS ENUM (
    'INSERT',
    'UPDATE',
    'DELETE'
);
--> statement-breakpoint
CREATE TYPE public.auth_event AS ENUM (
    'login_success',
    'login_failure',
    'logout',
    'locked_out',
    'password_set',
    'password_reset_issued',
    'session_revoked',
    'setup_code_issued',
    'setup_code_failure',
    'setup_locked',
    'setup_completed'
);
--> statement-breakpoint
-- True when the acting account (app.actor_role) is the owner.
CREATE FUNCTION public.actor_is_owner() RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  -- current_actor_role() answers 'member' when nothing is set, so an actorless
  -- call is refused rather than silently treated as privileged.
  SELECT current_actor_role() = 'owner';
$$;
--> statement-breakpoint
-- The app connects as statcat_app and says who is acting; only the owner may
-- add, rename, recolour, retire or reactivate a shop, or change its lines.
-- The schema owner's own connection (npm run shop, migrations, test fixtures)
-- names no actor and is allowed, as it is for npm run user.
CREATE FUNCTION public.actor_may_manage_shops() RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT current_user <> 'statcat_app' OR actor_is_owner();
$$;
--> statement-breakpoint
-- True when the acting account may suspend others: an administrator or the owner.
CREATE FUNCTION public.actor_may_suspend() RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT current_actor_role() IN ('owner', 'admin');
$$;
--> statement-breakpoint
CREATE FUNCTION public.add_count_type_size() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.unit_kind = 'count' THEN
    INSERT INTO product_sizes (product_type_id, label, normalized_key, amount, created_by, updated_by)
    VALUES (NEW.id, 'Each', 'each', 1, NEW.created_by, NEW.created_by);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- Creates an account. SECURITY DEFINER, so the application role holds no INSERT on
-- app_users; refused unless the acting account is the owner.
CREATE FUNCTION public.admin_create_user(p_email text, p_role public.app_role, p_display_name text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  new_id uuid;
BEGIN
  IF NOT actor_is_owner() THEN
    RAISE EXCEPTION 'Only the owner may create an account.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  INSERT INTO app_users (email, role, display_name, must_change_password)
  VALUES (p_email, p_role, nullif(btrim(p_display_name), ''), false)
  ON CONFLICT (lower(email)) DO NOTHING
  RETURNING id INTO new_id;

  IF new_id IS NULL THEN
    RAISE EXCEPTION 'An account with that email address already exists.'
      USING ERRCODE = 'unique_violation';
  END IF;

  RETURN new_id;
END;
$$;
--> statement-breakpoint
-- Changes an account's role. SECURITY DEFINER; the owner only.
CREATE FUNCTION public.admin_set_user_role(p_user_id uuid, p_role public.app_role) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NOT actor_is_owner() THEN
    RAISE EXCEPTION 'Only the owner may change a role.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  UPDATE app_users SET role = p_role WHERE id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No such account.' USING ERRCODE = 'no_data_found';
  END IF;
END;
$$;
--> statement-breakpoint
-- Suspends or restores an account. SECURITY DEFINER; refused for anyone who
-- may not suspend, and for the last active owner.
CREATE FUNCTION public.admin_set_user_status(p_user_id uuid, p_status public.app_user_status) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  target_role app_role;
BEGIN
  IF NOT actor_may_suspend() THEN
    RAISE EXCEPTION 'You may not change whether an account is active.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT role INTO target_role FROM app_users WHERE id = p_user_id;
  IF target_role IS NULL THEN
    RAISE EXCEPTION 'No such account.' USING ERRCODE = 'no_data_found';
  END IF;

  IF target_role = 'owner' AND NOT actor_is_owner() THEN
    RAISE EXCEPTION 'An administrator may not suspend an owner.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_status = 'active' AND NOT actor_is_owner() THEN
    RAISE EXCEPTION 'Only the owner may restore access to an account.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  UPDATE app_users SET status = p_status WHERE id = p_user_id;
END;
$$;
--> statement-breakpoint
-- activity_log is append-only: refuses UPDATE and DELETE, for the owner too.
CREATE FUNCTION public.block_activity_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'activity_log is append-only and cannot be modified.'
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
-- revenue_audit is append-only: refuses UPDATE and DELETE, for the owner too.
CREATE FUNCTION public.block_audit_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'revenue_audit is append-only and cannot be modified.'
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
-- auth_events is append-only: the trail of sign-ins and lockouts cannot be rewritten.
CREATE FUNCTION public.block_auth_event_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'auth_events is append-only and cannot be modified.'
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
-- Business rows are never deleted: they are voided with a reason, deactivated or
-- merged instead.
CREATE FUNCTION public.block_hard_delete() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION
    'Business rows cannot be deleted. Void the row instead (table: %, id: %).',
    TG_TABLE_NAME, OLD.id
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
-- Optimistic versioning: every update increments version, so a stale form is refused.
CREATE FUNCTION public.bump_row_version() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.version := OLD.version + 1;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.business_money_recorded() RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT EXISTS (SELECT 1 FROM daily_revenue)
      OR EXISTS (SELECT 1 FROM expenses)
      OR EXISTS (SELECT 1 FROM bulk_sales)
      OR EXISTS (SELECT 1 FROM deferred_sales)
      OR EXISTS (SELECT 1 FROM deferred_payments)
      OR EXISTS (SELECT 1 FROM cash_loans)
      OR EXISTS (SELECT 1 FROM loan_repayments)
      OR EXISTS (SELECT 1 FROM products WHERE cost_cents IS NOT NULL)
      OR EXISTS (SELECT 1 FROM stock_movements WHERE cost_cents IS NOT NULL);
$$;
--> statement-breakpoint
-- Grams per ounce locks once a weight is recorded (SC024). A pack's grams now
-- come from its size, and a weight type's size already locks it, so a pack
-- receipt no longer counts on its own: a count type's packs hold no grams.
CREATE FUNCTION public.business_weights_recorded() RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT EXISTS (SELECT 1 FROM product_sizes s JOIN product_types t ON t.id = s.product_type_id
                  WHERE t.unit_kind = 'weight');
$$;
--> statement-breakpoint
-- A credit sale is open while it is neither voided nor written off and less
-- has been paid against it than it came to.
CREATE FUNCTION public.credit_balance_open() RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM deferred_sales s
     WHERE s.voided_at IS NULL AND s.written_off_at IS NULL
       AND s.total_cents > coalesce((SELECT sum(p.amount_cents) FROM deferred_payments p
                                      WHERE p.deferred_sale_id = s.id AND p.voided_at IS NULL), 0));
$$;
--> statement-breakpoint
-- The account acting in this transaction, from app.actor_id, for the audit trail.
CREATE FUNCTION public.current_actor_id() RETURNS uuid
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE
  raw text;
BEGIN
  raw := current_setting('app.actor_id', true);
  IF raw IS NULL OR raw = '' THEN
    RETURN NULL;
  END IF;
  RETURN raw::uuid;
EXCEPTION WHEN invalid_text_representation THEN
  -- A malformed setting must not be allowed to masquerade as a valid actor.
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- The role of the account acting in this transaction, from app.actor_role.
CREATE FUNCTION public.current_actor_role() RETURNS text
    LANGUAGE sql STABLE
    AS $$
  SELECT coalesce(nullif(current_setting('app.actor_role', true), ''), 'member');
$$;
--> statement-breakpoint
-- A written-off loan's bad-debt expense changes only with its loan (SC013).
CREATE FUNCTION public.enforce_bad_debt_unchanged() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD.cash_loan_id IS NOT NULL AND (
       NEW.cash_loan_id IS DISTINCT FROM OLD.cash_loan_id
       OR NEW.amount_cents <> OLD.amount_cents
       OR NEW.business_date <> OLD.business_date
       OR NEW.shop_id <> OLD.shop_id
       OR NEW.voided_at IS DISTINCT FROM OLD.voided_at
     ) THEN
    RAISE EXCEPTION 'Expense % is the bad debt of cash loan % and changes only with it.',
      OLD.id, OLD.cash_loan_id
      USING ERRCODE = 'SC013';
  END IF;
  IF OLD.cash_loan_id IS NULL AND NEW.cash_loan_id IS NOT NULL THEN
    RAISE EXCEPTION 'An expense cannot be made the bad debt of a loan after it is written.'
      USING ERRCODE = 'SC013';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- SC034 now covers Packs as well as Credit: both name products, which are
-- managed with Products & stock.
CREATE FUNCTION public.enforce_business_features() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  old_credit boolean := CASE WHEN TG_OP = 'UPDATE' THEN OLD.feature_credit ELSE true END;
  old_loans boolean := CASE WHEN TG_OP = 'UPDATE' THEN OLD.feature_loans ELSE true END;
BEGIN
  IF NEW.feature_credit AND NOT NEW.feature_stock THEN
    RAISE EXCEPTION 'Credit sales are product sales, so Credit needs Products & stock on.'
      USING ERRCODE = 'SC034';
  END IF;
  IF NEW.feature_packs AND NOT NEW.feature_stock THEN
    RAISE EXCEPTION 'Pack receipts name products, so Packs needs Products & stock on.'
      USING ERRCODE = 'SC034';
  END IF;
  IF old_credit AND NOT NEW.feature_credit AND credit_balance_open() THEN
    RAISE EXCEPTION 'Credit cannot be switched off while a credit sale is still owed.'
      USING ERRCODE = 'SC035';
  END IF;
  IF old_loans AND NOT NEW.feature_loans AND loan_balance_open() THEN
    RAISE EXCEPTION 'Loans cannot be switched off while a loan is still owed.'
      USING ERRCODE = 'SC035';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- SC023 on logos, and logos are never changed or removed once stored.
CREATE FUNCTION public.enforce_business_logo() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'A stored logo cannot be changed or removed (id %). Upload another instead.', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT actor_is_owner() THEN
    RAISE EXCEPTION 'Only the owner can upload a logo.'
      USING ERRCODE = 'SC023';
  END IF;
  NEW.created_by := current_actor_id();
  NEW.sha256 := encode(sha256(NEW.image), 'hex');
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- SC023 to SC026. On insert the comparison is with the install defaults the
-- app was reading until now (USD, 28 g), so a first save cannot relabel money
-- or weights recorded before it either.
CREATE FUNCTION public.enforce_business_settings() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  old_currency text := CASE WHEN TG_OP = 'UPDATE' THEN OLD.currency ELSE 'USD' END;
  old_ounce numeric := CASE WHEN TG_OP = 'UPDATE' THEN OLD.grams_per_ounce ELSE 28 END;
BEGIN
  IF NOT actor_is_owner() THEN
    RAISE EXCEPTION 'Only the owner can change the business settings.'
      USING ERRCODE = 'SC023';
  END IF;
  IF NEW.currency IS DISTINCT FROM old_currency AND business_money_recorded() THEN
    RAISE EXCEPTION 'Money has been recorded in %; the currency cannot change.', old_currency
      USING ERRCODE = 'SC025';
  END IF;
  IF NEW.grams_per_ounce IS DISTINCT FROM old_ounce AND business_weights_recorded() THEN
    RAISE EXCEPTION 'Weights have been recorded at % g an ounce; that cannot change.', old_ounce
      USING ERRCODE = 'SC024';
  END IF;
  IF (TG_OP = 'INSERT' OR NEW.timezone IS DISTINCT FROM OLD.timezone)
     AND NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = NEW.timezone) THEN
    RAISE EXCEPTION 'Unknown timezone %.', NEW.timezone
      USING ERRCODE = 'SC026';
  END IF;
  NEW.updated_by := current_actor_id();
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := current_actor_id();
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- A cash loan with repayments cannot be voided (SC010) or reduced below what has
-- been repaid (SC012).
CREATE FUNCTION public.enforce_cash_loan_change() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  repaid bigint;
BEGIN
  SELECT coalesce(sum(amount_cents), 0) INTO repaid
  FROM loan_repayments
  WHERE cash_loan_id = NEW.id AND voided_at IS NULL;

  IF repaid = 0 THEN
    RETURN NEW;
  END IF;

  -- Voiding says the loan never happened, which the money repaid contradicts.
  IF OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cash loan % has % repaid against it; void the repayments first.',
      NEW.id, repaid
      USING ERRCODE = 'SC010';
  END IF;

  IF NEW.principal_cents + NEW.interest_cents < repaid THEN
    RAISE EXCEPTION 'Cash loan % cannot total % when % has already been repaid.',
      NEW.id, NEW.principal_cents + NEW.interest_cents, repaid
      USING ERRCODE = 'SC012';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- SC030: the app never sets or changes a category's system role.
CREATE FUNCTION public.enforce_category_system_key() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.system_key IS NOT NULL AND current_user = 'statcat_app' THEN
    RAISE EXCEPTION 'A category''s system role is set by migration only.'
      USING ERRCODE = 'SC030';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.system_key IS DISTINCT FROM OLD.system_key THEN
    RAISE EXCEPTION 'Category % keeps its system role.', OLD.id
      USING ERRCODE = 'SC030';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- Refuses writing into, or moving an entry out of, a closed period of its shop
-- (SC001), unless the acting account is an administrator or the owner.
CREATE FUNCTION public.enforce_closed_period() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  target_shop bigint;
  target_date date;
  blocking_period bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_shop := OLD.shop_id;
    target_date := OLD.business_date;
  ELSE
    target_shop := NEW.shop_id;
    target_date := NEW.business_date;
  END IF;

  -- An administrator or the owner may still edit a closed period; the audit
  -- records it.
  IF current_actor_role() IN ('admin', 'owner') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  SELECT id INTO blocking_period
  FROM closed_periods
  WHERE shop_id = target_shop
    AND reopened_at IS NULL
    AND target_date BETWEEN period_start AND period_end
  LIMIT 1;

  IF blocking_period IS NOT NULL THEN
    RAISE EXCEPTION
      'Business date % is in a closed accounting period (id %). An administrator must reopen it first.',
      target_date, blocking_period
      USING ERRCODE = 'SC001';
  END IF;

  -- An UPDATE that moves a row out of a closed period must also be checked
  -- against where the row came from, or a member could edit closed history by
  -- redating it.
  IF TG_OP = 'UPDATE' AND OLD.business_date IS DISTINCT FROM NEW.business_date THEN
    SELECT id INTO blocking_period
    FROM closed_periods
    WHERE shop_id = OLD.shop_id
      AND reopened_at IS NULL
      AND OLD.business_date BETWEEN period_start AND period_end
    LIMIT 1;

    IF blocking_period IS NOT NULL THEN
      RAISE EXCEPTION
        'Original business date % is in a closed accounting period (id %).',
        OLD.business_date, blocking_period
        USING ERRCODE = 'SC001';
    END IF;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;
--> statement-breakpoint
-- A day counted in lines equals their sum (SC007). Deferred to commit, and
-- checked from both tables, so a day and its lines can be written in either order.
CREATE FUNCTION public.enforce_counter_lines_total() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  day_id bigint;
  day_total bigint;
  lines_total bigint;
BEGIN
  IF TG_TABLE_NAME = 'daily_revenue' THEN
    day_id := NEW.id;
  ELSE
    day_id := NEW.daily_revenue_id;
  END IF;

  SELECT sum(amount_cents) INTO lines_total
  FROM counter_revenue_lines WHERE daily_revenue_id = day_id;
  IF lines_total IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT amount_cents INTO day_total FROM daily_revenue WHERE id = day_id;
  IF day_total IS DISTINCT FROM lines_total THEN
    RAISE EXCEPTION
      'Counter revenue % totals % but its lines add up to %.',
      day_id, day_total, lines_total
      USING ERRCODE = 'SC007';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- A credit payment belongs to its sale's shop (SC005), is refused on a voided
-- sale (SC003), and never takes the sale past its total (SC002).
CREATE FUNCTION public.enforce_deferred_payment() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  sale_total  bigint;
  sale_voided timestamptz;
  sale_shop   bigint;
  already_paid bigint;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.voided_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT total_cents, voided_at, shop_id
    INTO sale_total, sale_voided, sale_shop
  FROM deferred_sales WHERE id = NEW.deferred_sale_id
  FOR UPDATE;

  IF sale_total IS NULL THEN
    RAISE EXCEPTION 'Deferred sale % does not exist.', NEW.deferred_sale_id
      USING ERRCODE = 'foreign_key_violation';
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
-- A credit sale with payments cannot be voided (SC004) or reduced below what has
-- been paid (SC006).
CREATE FUNCTION public.enforce_deferred_sale_change() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  paid bigint;
BEGIN
  SELECT coalesce(sum(amount_cents), 0) INTO paid
  FROM deferred_payments
  WHERE deferred_sale_id = NEW.id AND voided_at IS NULL;

  IF paid = 0 THEN
    RETURN NEW;
  END IF;

  -- Voiding says the sale never happened; the payments against it would then be
  -- revenue with no source. Void those first, or write the debt off.
  IF OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL THEN
    RAISE EXCEPTION
      'Deferred sale % has % in payments against it; void those first or write the debt off.',
      NEW.id, paid
      USING ERRCODE = 'SC004';
  END IF;

  -- A repricing that contradicts money already received.
  IF NEW.quantity * NEW.unit_price_cents < paid THEN
    RAISE EXCEPTION
      'Deferred sale % cannot total % when % has already been paid against it.',
      NEW.id, NEW.quantity * NEW.unit_price_cents, paid
      USING ERRCODE = 'SC006';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- Who an expense other than salary paid.
--
--   SC016  A new expense names a payee, unless its category pays staff or it
--          is a loan's bad debt (cash_loan_id: it paid nobody). Once named,
--          the payee is not taken away while the expense stays one that needs
--          a payee.
--   SC017  The payee is tagged for the expense's category. Checked only when
--          the payee or category changes, so untagging a payee later leaves
--          the expenses already filed against it as they are.
--   SC018  Salary names staff, never a payee.
CREATE FUNCTION public.enforce_expense_payee() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  pays boolean;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.category_id = OLD.category_id
     AND NEW.payee_id IS NOT DISTINCT FROM OLD.payee_id THEN
    RETURN NEW;
  END IF;

  SELECT pays_staff INTO pays FROM expense_categories WHERE id = NEW.category_id;
  pays := coalesce(pays, false);

  IF NEW.payee_id IS NOT NULL THEN
    IF pays THEN
      RAISE EXCEPTION 'Expense % is salary, which names staff rather than a payee.', NEW.id
        USING ERRCODE = 'SC018';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM payee_categories
       WHERE payee_id = NEW.payee_id AND category_id = NEW.category_id AND is_active
    ) THEN
      RAISE EXCEPTION 'Payee % is not paid under category %.', NEW.payee_id, NEW.category_id
        USING ERRCODE = 'SC017';
    END IF;
    RETURN NEW;
  END IF;

  IF NOT pays AND NEW.cash_loan_id IS NULL THEN
    IF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION 'An expense must name who it was paid to.'
        USING ERRCODE = 'SC016';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.payee_id IS NOT NULL THEN
      RAISE EXCEPTION 'Expense % was paid to someone, and still must be.', NEW.id
        USING ERRCODE = 'SC016';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- Who an expense paid.
--
--   * A new expense in a category that pays staff names a person (SC014).
--   * Only an expense in such a category names one (SC015). This also refuses
--     merging a staff-paying category into one that does not while its rows
--     name people, which would leave pay filed as something else.
--   * Once named, the person is not taken away while the expense stays pay
--     (SC014). Moving it to another category takes the person with it.
CREATE FUNCTION public.enforce_expense_staff() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  pays boolean;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.category_id = OLD.category_id
     AND NEW.staff_id IS NOT DISTINCT FROM OLD.staff_id THEN
    RETURN NEW;
  END IF;

  SELECT pays_staff INTO pays FROM expense_categories WHERE id = NEW.category_id;

  IF NEW.staff_id IS NOT NULL AND NOT coalesce(pays, false) THEN
    RAISE EXCEPTION 'Expense % names a person paid, but its category does not pay staff.', NEW.id
      USING ERRCODE = 'SC015';
  END IF;

  IF coalesce(pays, false) AND NEW.staff_id IS NULL THEN
    IF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION 'A salary expense must name the person paid.'
        USING ERRCODE = 'SC014';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.staff_id IS NOT NULL THEN
      RAISE EXCEPTION 'Expense % paid a person, and still must.', NEW.id
        USING ERRCODE = 'SC014';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- SC033: a new entry for a switched-off feature. The feature is the trigger's
-- argument. Updates are left alone, so a reviewed correction or a void of an
-- old entry still goes through.
CREATE FUNCTION public.enforce_feature_enabled() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NOT feature_enabled(TG_ARGV[0]) THEN
    RAISE EXCEPTION 'The % feature is switched off, so nothing new can be recorded in it.', TG_ARGV[0]
      USING ERRCODE = 'SC033';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- There is always at least one active owner: the last cannot be demoted, suspended
-- or deleted.
CREATE FUNCTION public.enforce_last_owner() RETURNS trigger
    LANGUAGE plpgsql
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
-- A repayment belongs to its loan's shop, never takes the loan past its total, and
-- is refused once the loan is written off (SC009).
CREATE FUNCTION public.enforce_loan_repayment() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  loan_total   bigint;
  loan_shop    bigint;
  loan_voided  timestamptz;
  loan_written timestamptz;
  already_paid bigint;
BEGIN
  SELECT principal_cents + interest_cents, shop_id, voided_at, written_off_at
    INTO loan_total, loan_shop, loan_voided, loan_written
  FROM cash_loans WHERE id = NEW.cash_loan_id
  FOR UPDATE;

  IF loan_total IS NULL THEN
    RAISE EXCEPTION 'Cash loan % does not exist.', NEW.cash_loan_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  -- Once a loan is written off its loss is booked from what had been repaid,
  -- so no repayment of it may be added, changed or voided after.
  IF loan_written IS NOT NULL THEN
    RAISE EXCEPTION 'Cash loan % has been written off; its repayments are fixed.',
      NEW.cash_loan_id
      USING ERRCODE = 'SC009';
  END IF;

  -- Voiding a repayment only ever reduces what was repaid.
  IF TG_OP = 'UPDATE' AND NEW.voided_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.shop_id <> loan_shop THEN
    RAISE EXCEPTION 'Repayment shop % does not match loan % (shop %).',
      NEW.shop_id, NEW.cash_loan_id, loan_shop
      USING ERRCODE = 'SC011';
  END IF;

  IF loan_voided IS NOT NULL THEN
    RAISE EXCEPTION 'Cash loan % is closed and cannot take a repayment.', NEW.cash_loan_id
      USING ERRCODE = 'SC009';
  END IF;

  SELECT coalesce(sum(amount_cents), 0) INTO already_paid
  FROM loan_repayments
  WHERE cash_loan_id = NEW.cash_loan_id AND voided_at IS NULL AND id <> NEW.id;

  IF already_paid + NEW.amount_cents > loan_total THEN
    RAISE EXCEPTION 'Repayment of % would exceed the % owed on loan % (% already repaid).',
      NEW.amount_cents, loan_total, NEW.cash_loan_id, already_paid
      USING ERRCODE = 'SC008';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- SC022 on stock entries: a counted product moves in whole units.
CREATE FUNCTION public.enforce_movement_unit() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.amount <> trunc(NEW.amount)
     AND (SELECT t.unit_kind FROM products p JOIN product_types t ON t.id = p.product_type_id
           WHERE p.id = NEW.product_id) = 'count' THEN
    RAISE EXCEPTION 'Product % is counted in whole units, not %.', NEW.product_id, NEW.amount
      USING ERRCODE = 'SC022';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- SC021, SC022 on sizes: a size stays with the type it was made for, and a
-- count type's sizes are whole units.
CREATE FUNCTION public.enforce_product_size() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.product_type_id IS DISTINCT FROM OLD.product_type_id THEN
    RAISE EXCEPTION 'Size % belongs to product type %; it cannot move.', NEW.id, OLD.product_type_id
      USING ERRCODE = 'SC021';
  END IF;
  IF NEW.amount <> trunc(NEW.amount)
     AND (SELECT unit_kind FROM product_types WHERE id = NEW.product_type_id) = 'count' THEN
    RAISE EXCEPTION 'A size of a counted product type is a whole number of units, not %.', NEW.amount
      USING ERRCODE = 'SC022';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
--   SC019  Stock never goes below zero. Checked whenever a row takes stock
--          from a product: a sale, a larger correction, a downward
--          adjustment, or voiding a receipt. The product row is locked first,
--          so two sales of the last of it cannot both succeed.
CREATE FUNCTION public.enforce_product_stock() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  is_movement boolean := TG_TABLE_NAME = 'stock_movements';
  old_effect numeric := 0;
  new_effect numeric := 0;
  product bigint;
  on_hand numeric;
BEGIN
  -- Separate statements, not one CASE: each table has only its own columns,
  -- and PL/pgSQL resolves a field only in a branch it runs.
  IF TG_OP = 'UPDATE' AND OLD.voided_at IS NULL THEN
    IF is_movement THEN
      old_effect := OLD.amount;
    ELSE
      old_effect := -(OLD.size_amount * OLD.quantity);
    END IF;
  END IF;
  IF NEW.voided_at IS NULL THEN
    IF is_movement THEN
      new_effect := NEW.amount;
    ELSE
      new_effect := -(NEW.size_amount * NEW.quantity);
    END IF;
  END IF;

  FOREACH product IN ARRAY ARRAY[NEW.product_id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.product_id END]
  LOOP
    CONTINUE WHEN product IS NULL;
    -- Only a row that takes stock away from this product is checked.
    IF (CASE WHEN product IS NOT DISTINCT FROM NEW.product_id THEN new_effect ELSE 0 END)
       - (CASE WHEN TG_OP = 'UPDATE' AND product IS NOT DISTINCT FROM OLD.product_id
               THEN old_effect ELSE 0 END) >= 0 THEN
      CONTINUE;
    END IF;
    PERFORM 1 FROM products WHERE id = product FOR UPDATE;
    on_hand := product_on_hand(product);
    IF on_hand < 0 THEN
      RAISE EXCEPTION 'Product % would have % in stock.', product, on_hand
        USING ERRCODE = 'SC019';
    END IF;
  END LOOP;

  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- SC021, SC022 on product types: the unit kind is fixed once a product uses
-- the type. A count type is given its one size, "Each", as it is created.
CREATE FUNCTION public.enforce_product_type() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.unit_kind IS DISTINCT FROM OLD.unit_kind
     AND EXISTS (SELECT 1 FROM products WHERE product_type_id = NEW.id) THEN
    RAISE EXCEPTION 'Product type % has products; its unit cannot change.', NEW.id
      USING ERRCODE = 'SC021';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- SC021: a product's type is fixed once a pack receipt names it too, since
-- the receipt's size is one of that type's.
CREATE FUNCTION public.enforce_product_type_fixed() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.product_type_id IS DISTINCT FROM OLD.product_type_id
     AND (EXISTS (SELECT 1 FROM stock_movements WHERE product_id = NEW.id)
          OR EXISTS (SELECT 1 FROM bulk_sales WHERE product_id = NEW.id)
          OR EXISTS (SELECT 1 FROM deferred_sales WHERE product_id = NEW.id)
          OR EXISTS (SELECT 1 FROM pack_receipts WHERE product_id = NEW.id)) THEN
    RAISE EXCEPTION 'Product % has stock, sales or pack receipts; its type cannot change.', NEW.id
      USING ERRCODE = 'SC021';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- SC029 on lines.
CREATE FUNCTION public.enforce_revenue_line_rules() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NOT actor_may_manage_shops() THEN
    RAISE EXCEPTION 'Only the owner can add, rename or retire counter lines.'
      USING ERRCODE = 'SC029';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.shop_id IS DISTINCT FROM OLD.shop_id THEN
    RAISE EXCEPTION 'Counter line % belongs to its shop and cannot move.', OLD.id
      USING ERRCODE = 'SC029';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- SC028 and SC029 on shops; picks a colour for a new shop that names none.
CREATE FUNCTION public.enforce_shop_rules() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  trading bigint;
BEGIN
  IF NOT actor_may_manage_shops() THEN
    RAISE EXCEPTION 'Only the owner can add, rename or retire shops.'
      USING ERRCODE = 'SC029';
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.retired_at := NULL;
    NEW.retired_by := NULL;
    IF NEW.tone IS NULL THEN
      -- The first colour no trading shop wears; with all eight worn, the one
      -- fewest wear.
      SELECT t INTO NEW.tone
        FROM generate_series(1, 8) AS t
        LEFT JOIN shops s ON s.tone = t AND s.retired_at IS NULL
       GROUP BY t
       ORDER BY count(s.id), t
       LIMIT 1;
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.retired_at IS NULL AND NEW.retired_at IS NOT NULL THEN
    -- Serialises retirements, so two shops retired at once cannot each see
    -- the other still trading and leave none.
    PERFORM pg_advisory_xact_lock(hashtext('statcat.shops.retire'));
    SELECT count(*) INTO trading FROM shops WHERE retired_at IS NULL AND id <> NEW.id;
    IF trading = 0 THEN
      RAISE EXCEPTION 'Shop % is the last one trading, so it cannot be retired.', NEW.id
        USING ERRCODE = 'SC028';
    END IF;
    NEW.retired_by := current_actor_id();
    -- Sessions working in it are asked to choose a shop again.
    UPDATE sessions SET shop_id = NULL WHERE shop_id = NEW.id;
  ELSIF NEW.retired_at IS NULL THEN
    NEW.retired_by := NULL;
  ELSE
    -- Still retired: keep when and by whom.
    NEW.retired_at := OLD.retired_at;
    NEW.retired_by := OLD.retired_by;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- SC027: a retired shop takes no new entries. On every table an entry or a
-- list a new entry is chosen from is written to. Updates are left alone, so
-- what a retired shop recorded can still be corrected and voided; an update
-- that moves a row into a retired shop is refused like an insert. Not on
-- counter_revenue_lines: a line amount belongs to a day, which is refused
-- here, and correcting an old day may add the amount of a line it lacked.
-- Nor on closed_periods: closing a retired shop's books is still allowed.
CREATE FUNCTION public.enforce_shop_trading() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  retired timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.shop_id IS NOT DISTINCT FROM OLD.shop_id THEN
    RETURN NEW;
  END IF;
  -- FOR SHARE, so an entry and the shop's retirement cannot pass each other:
  -- whichever comes second waits for the first and sees what it did.
  SELECT retired_at INTO retired FROM shops WHERE id = NEW.shop_id FOR SHARE;
  IF retired IS NOT NULL THEN
    RAISE EXCEPTION 'Shop % is retired, so it takes no new entries (%).', NEW.shop_id, TG_TABLE_NAME
      USING ERRCODE = 'SC027';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- Whether a feature is on. A missing row is a fresh install: everything on.
CREATE FUNCTION public.feature_enabled(feature text) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT coalesce(
    (SELECT CASE feature
              WHEN 'packs' THEN feature_packs
              WHEN 'stock' THEN feature_stock
              WHEN 'credit' THEN feature_credit
              WHEN 'loans' THEN feature_loans
            END
       FROM business_settings WHERE id = 1),
    CASE WHEN feature IN ('packs', 'stock', 'credit', 'loans') THEN true END);
$$;
--> statement-breakpoint
-- Pins version to 1 on insert. The application holds INSERT on the column, so the
-- starting value is enforced here rather than by a grant.
CREATE FUNCTION public.force_initial_version() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.version := 1;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- The same for a cash loan and its repayments.
CREATE FUNCTION public.loan_balance_open() RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM cash_loans l
     WHERE l.voided_at IS NULL AND l.written_off_at IS NULL
       AND l.total_cents > coalesce((SELECT sum(r.amount_cents) FROM loan_repayments r
                                      WHERE r.cash_loan_id = l.id AND r.voided_at IS NULL), 0));
$$;
--> statement-breakpoint
-- Stock on hand of one product, in its base unit, from every row that is not
-- voided. A written-off credit sale still counts: the goods left.
CREATE FUNCTION public.product_on_hand(product bigint) RETURNS numeric
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT coalesce((SELECT sum(amount) FROM stock_movements
                    WHERE product_id = product AND voided_at IS NULL), 0)
       - coalesce((SELECT sum(size_amount * quantity) FROM bulk_sales
                    WHERE product_id = product AND voided_at IS NULL), 0)
       - coalesce((SELECT sum(size_amount * quantity) FROM deferred_sales
                    WHERE product_id = product AND voided_at IS NULL), 0);
$$;
--> statement-breakpoint
-- Writes every insert, update and delete to revenue_audit with the acting account.
-- SECURITY DEFINER: the application role cannot write the audit trail itself.
CREATE FUNCTION public.record_audit() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  before_row jsonb;
  after_row jsonb;
  subject_id text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    after_row := to_jsonb(NEW);
    subject_id := NEW.id::text;
  ELSIF TG_OP = 'UPDATE' THEN
    before_row := to_jsonb(OLD);
    after_row := to_jsonb(NEW);
    subject_id := NEW.id::text;
  ELSE
    before_row := to_jsonb(OLD);
    subject_id := OLD.id::text;
  END IF;

  INSERT INTO revenue_audit (table_name, row_id, operation, actor_id, row_before, row_after, reason)
  VALUES (
    TG_TABLE_NAME,
    subject_id,
    TG_OP::audit_operation,
    current_actor_id(),
    redact_sensitive(before_row),
    redact_sensitive(after_row),
    left(nullif(current_setting('app.reason', true), ''), 1000)
  );

  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- The code's hash never reaches the audit trail.
CREATE FUNCTION public.redact_sensitive(payload jsonb) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT CASE WHEN payload IS NULL THEN NULL ELSE
    payload - 'password_hash' - 'setup_token_hash' - 'token_hash' - 'search_vector' - 'image'
            - 'code_hash'
  END;
$$;
--> statement-breakpoint
-- A sale's brand and name are its product's, and its size's label and amount
-- are its size's. Copied when the product or size is set or changed, and left
-- alone otherwise: a merge of brands repoints the sale and the product
-- together, and a size renamed later leaves past sales as they were.
--   SC020  The size is one of the product's type.
CREATE FUNCTION public.sale_follows_product() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  product_type bigint;
  size_type bigint;
BEGIN
  IF TG_OP = 'INSERT' OR NEW.product_id IS DISTINCT FROM OLD.product_id
     OR NEW.size_id IS DISTINCT FROM OLD.size_id THEN
    SELECT brand_id, variety_id, product_type_id INTO NEW.brand_id, NEW.variety_id, product_type
      FROM products WHERE id = NEW.product_id;
    SELECT product_type_id, label, amount INTO size_type, NEW.size_label, NEW.size_amount
      FROM product_sizes WHERE id = NEW.size_id;
    IF size_type IS DISTINCT FROM product_type THEN
      RAISE EXCEPTION 'Size % is not a size of product %''s type.', NEW.size_id, NEW.product_id
        USING ERRCODE = 'SC020';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- Checks a code someone typed, counting a wrong one. Answers rather than
-- raising, so the count it writes is kept:
--   ok       the code is right and current
--   wrong    it is not the code (a try is counted)
--   locked   too many wrong tries; wait, or issue a new code
--   expired  it was the code, but it has run out; issue a new one
--   none     no code has been issued
--   done     an account exists, so setup is closed
CREATE FUNCTION public.setup_check_code(p_code_hash text, p_ip text, p_user_agent text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  r setup_code%ROWTYPE;
  attempts integer;
BEGIN
  -- Serialises every check and the setup itself on the one row.
  SELECT * INTO r FROM setup_code WHERE id = 1 FOR UPDATE;
  IF EXISTS (SELECT 1 FROM app_users) THEN
    RETURN 'done';
  END IF;
  IF r.id IS NULL OR r.used_at IS NOT NULL THEN
    RETURN 'none';
  END IF;
  IF r.locked_until IS NOT NULL AND r.locked_until > now() THEN
    RETURN 'locked';
  END IF;

  IF p_code_hash IS NOT NULL AND p_code_hash = r.code_hash THEN
    IF r.expires_at <= now() THEN
      RETURN 'expired';
    END IF;
    UPDATE setup_code SET failed_count = 0, locked_until = NULL, updated_at = now() WHERE id = 1;
    RETURN 'ok';
  END IF;

  attempts := r.failed_count + 1;
  IF attempts >= 5 THEN
    UPDATE setup_code
       SET failed_count = 0, locked_until = now() + interval '15 minutes', updated_at = now()
     WHERE id = 1;
    INSERT INTO auth_events (event, detail, ip_address, user_agent)
    VALUES ('setup_locked', format('setup locked after %s wrong codes', attempts),
            left(p_ip, 100), left(p_user_agent, 512));
    RETURN 'locked';
  END IF;
  UPDATE setup_code SET failed_count = attempts, locked_until = NULL, updated_at = now() WHERE id = 1;
  INSERT INTO auth_events (event, detail, ip_address, user_agent)
  VALUES ('setup_code_failure', format('wrong setup code, attempt %s', attempts),
          left(p_ip, 100), left(p_user_agent, 512));
  RETURN 'wrong';
END;
$$;
--> statement-breakpoint
-- Creates the first account, the owner, if the code is still good and no
-- account exists, and makes it the transaction's actor, so everything else
-- setup writes in the same transaction is the owner's own work and passes the
-- owner-only rules (SC023, SC029). Raises rather than counting: the app checks
-- the code with setup_check_code first, and this check only closes the gap
-- between the two.
CREATE FUNCTION public.setup_create_owner(p_code_hash text, p_email text, p_display_name text, p_password_hash text, p_ip text, p_user_agent text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  r setup_code%ROWTYPE;
  new_id uuid;
BEGIN
  SELECT * INTO r FROM setup_code WHERE id = 1 FOR UPDATE;
  IF EXISTS (SELECT 1 FROM app_users) THEN
    RAISE EXCEPTION 'Setup is already done: an account exists.' USING ERRCODE = 'SC031';
  END IF;
  IF r.id IS NULL OR r.used_at IS NOT NULL OR p_code_hash IS NULL OR p_code_hash <> r.code_hash
     OR r.expires_at <= now() OR (r.locked_until IS NOT NULL AND r.locked_until > now()) THEN
    RAISE EXCEPTION 'The setup code is not valid.' USING ERRCODE = 'SC032';
  END IF;
  IF p_password_hash IS NULL OR p_password_hash = '' THEN
    RAISE EXCEPTION 'The owner needs a password.' USING ERRCODE = 'not_null_violation';
  END IF;

  INSERT INTO app_users
    (email, role, status, display_name, password_hash, password_updated_at, must_change_password)
  VALUES
    (btrim(p_email), 'owner', 'active', nullif(btrim(p_display_name), ''), p_password_hash, now(), false)
  RETURNING id INTO new_id;

  UPDATE setup_code
     SET used_at = now(), expires_at = now(), failed_count = 0, locked_until = NULL,
         updated_at = now()
   WHERE id = 1;

  PERFORM set_config('app.actor_id', new_id::text, true);
  PERFORM set_config('app.actor_role', 'owner', true);

  INSERT INTO auth_events (user_id, email_attempted, event, detail, ip_address, user_agent)
  VALUES (new_id, left(btrim(p_email), 320), 'setup_completed', 'first-run setup created the owner',
          left(p_ip, 100), left(p_user_agent, 512));
  RETURN new_id;
END;
$$;
--> statement-breakpoint
CREATE TABLE public.activity_log (
    id bigint NOT NULL,
    actor_id uuid,
    action text NOT NULL,
    detail jsonb,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    ip_address text,
    user_agent text
);
--> statement-breakpoint
ALTER TABLE public.activity_log ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.activity_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.app_users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email text NOT NULL,
    display_name text,
    role public.app_role DEFAULT 'member'::public.app_role NOT NULL,
    status public.app_user_status DEFAULT 'active'::public.app_user_status NOT NULL,
    password_hash text,
    password_updated_at timestamp with time zone,
    must_change_password boolean DEFAULT false NOT NULL,
    failed_login_count integer DEFAULT 0 NOT NULL,
    locked_until timestamp with time zone,
    last_login_at timestamp with time zone,
    setup_token_hash text,
    setup_token_expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT app_users_failed_login_non_negative CHECK ((failed_login_count >= 0))
);
--> statement-breakpoint
CREATE TABLE public.auth_events (
    id bigint NOT NULL,
    user_id uuid,
    email_attempted text,
    event public.auth_event NOT NULL,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    ip_address text,
    user_agent text,
    detail text,
    CONSTRAINT auth_events_detail_len CHECK ((length(detail) <= 1000)),
    CONSTRAINT auth_events_email_attempted_len CHECK ((length(email_attempted) <= 320)),
    CONSTRAINT auth_events_ip_address_len CHECK ((length(ip_address) <= 100)),
    CONSTRAINT auth_events_user_agent_len CHECK ((length(user_agent) <= 512))
);
--> statement-breakpoint
ALTER TABLE public.auth_events ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.auth_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.backup_runs (
    id bigint NOT NULL,
    repo integer NOT NULL,
    kind text NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone,
    status text NOT NULL,
    detail text,
    size_bytes bigint,
    CONSTRAINT backup_runs_repo_valid CHECK (((repo >= 1) AND (repo <= 4)))
);
--> statement-breakpoint
ALTER TABLE public.backup_runs ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.backup_runs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.brands (
    id bigint NOT NULL,
    name text NOT NULL,
    normalized_key text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    merged_into bigint,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT brands_not_merged_into_self CHECK ((merged_into <> id))
);
--> statement-breakpoint
ALTER TABLE public.brands ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.brands_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.bulk_sales (
    id bigint NOT NULL,
    shop_id bigint NOT NULL,
    business_date date NOT NULL,
    product_id bigint NOT NULL,
    brand_id bigint NOT NULL,
    variety_id bigint NOT NULL,
    brand_source_text text,
    variety_source_text text,
    size_id bigint NOT NULL,
    size_label text NOT NULL,
    size_amount numeric(10,3) NOT NULL,
    unit_cost_cents bigint,
    quantity integer NOT NULL,
    unit_price_cents bigint NOT NULL,
    line_total_cents bigint GENERATED ALWAYS AS ((quantity * unit_price_cents)) STORED,
    version integer DEFAULT 1 NOT NULL,
    idempotency_key uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    updated_by uuid,
    voided_at timestamp with time zone,
    voided_by uuid,
    void_reason text,
    CONSTRAINT bulk_sales_cost_non_negative CHECK (((unit_cost_cents IS NULL) OR (unit_cost_cents >= 0))),
    CONSTRAINT bulk_sales_price_non_negative CHECK ((unit_price_cents >= 0)),
    CONSTRAINT bulk_sales_quantity_positive CHECK ((quantity > 0)),
    CONSTRAINT bulk_sales_size_amount_positive CHECK ((size_amount > (0)::numeric))
);
--> statement-breakpoint
ALTER TABLE public.bulk_sales ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.bulk_sales_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.business_logos (
    id bigint NOT NULL,
    content_type text NOT NULL,
    image bytea NOT NULL,
    sha256 text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    CONSTRAINT business_logos_content_type CHECK ((content_type = ANY (ARRAY['image/png'::text, 'image/jpeg'::text, 'image/webp'::text]))),
    CONSTRAINT business_logos_sha256 CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT business_logos_signature CHECK ((((content_type = 'image/png'::text) AND (SUBSTRING(image FROM 1 FOR 8) = '\x89504e470d0a1a0a'::bytea)) OR ((content_type = 'image/jpeg'::text) AND (SUBSTRING(image FROM 1 FOR 3) = '\xffd8ff'::bytea)) OR ((content_type = 'image/webp'::text) AND (SUBSTRING(image FROM 1 FOR 4) = '\x52494646'::bytea) AND (SUBSTRING(image FROM 9 FOR 4) = '\x57454250'::bytea)))),
    CONSTRAINT business_logos_size CHECK (((octet_length(image) >= 1) AND (octet_length(image) <= 524288)))
);
--> statement-breakpoint
ALTER TABLE public.business_logos ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.business_logos_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.business_settings (
    id smallint DEFAULT 1 NOT NULL,
    name text NOT NULL,
    short_name text,
    currency text DEFAULT 'USD'::text NOT NULL,
    locale text DEFAULT 'en-US'::text NOT NULL,
    timezone text NOT NULL,
    grams_per_ounce numeric(5,2) DEFAULT '28'::numeric NOT NULL,
    accent text DEFAULT 'sage'::text NOT NULL,
    logo_id bigint,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    updated_by uuid,
    feature_packs boolean DEFAULT true NOT NULL,
    feature_stock boolean DEFAULT true NOT NULL,
    feature_credit boolean DEFAULT true NOT NULL,
    feature_loans boolean DEFAULT true NOT NULL,
    CONSTRAINT business_settings_accent CHECK ((accent = ANY (ARRAY['sage'::text, 'slate'::text, 'plum'::text, 'ochre'::text, 'brick'::text, 'teal'::text]))),
    CONSTRAINT business_settings_currency CHECK ((currency = ANY (ARRAY['USD'::text, 'CAD'::text, 'EUR'::text, 'GBP'::text, 'AUD'::text, 'NZD'::text, 'MXN'::text, 'CHF'::text, 'SEK'::text, 'NOK'::text, 'DKK'::text, 'PLN'::text, 'ZAR'::text, 'SGD'::text, 'HKD'::text, 'INR'::text, 'BRL'::text, 'PHP'::text, 'THB'::text, 'JMD'::text, 'TTD'::text, 'BSD'::text, 'XCD'::text]))),
    CONSTRAINT business_settings_grams_per_ounce CHECK ((grams_per_ounce = ANY (ARRAY[(28)::numeric, 28.35]))),
    CONSTRAINT business_settings_locale CHECK ((locale ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|[0-9]{3}))?$'::text)),
    CONSTRAINT business_settings_name CHECK (((name = btrim(name)) AND ((char_length(name) >= 1) AND (char_length(name) <= 80)))),
    CONSTRAINT business_settings_short_name CHECK (((short_name IS NULL) OR ((short_name = btrim(short_name)) AND ((char_length(short_name) >= 1) AND (char_length(short_name) <= 24))))),
    CONSTRAINT business_settings_single_row CHECK ((id = 1))
);
--> statement-breakpoint
CREATE TABLE public.buyers (
    id bigint NOT NULL,
    shop_id bigint NOT NULL,
    name text NOT NULL,
    normalized_key text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    merged_into bigint,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT buyers_not_merged_into_self CHECK ((merged_into <> id))
);
--> statement-breakpoint
ALTER TABLE public.buyers ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.buyers_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.cash_loans (
    id bigint NOT NULL,
    shop_id bigint NOT NULL,
    business_date date NOT NULL,
    buyer_id bigint NOT NULL,
    buyer_source_text text,
    principal_cents bigint NOT NULL,
    interest_cents bigint DEFAULT 0 NOT NULL,
    total_cents bigint GENERATED ALWAYS AS ((principal_cents + interest_cents)) STORED,
    due_date date,
    written_off_at timestamp with time zone,
    write_off_reason text,
    notes text,
    version integer DEFAULT 1 NOT NULL,
    idempotency_key uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    updated_by uuid,
    voided_at timestamp with time zone,
    voided_by uuid,
    void_reason text,
    CONSTRAINT cash_loans_due_not_before_loan CHECK (((due_date IS NULL) OR (due_date >= business_date))),
    CONSTRAINT cash_loans_interest_non_negative CHECK ((interest_cents >= 0)),
    CONSTRAINT cash_loans_principal_positive CHECK ((principal_cents > 0))
);
--> statement-breakpoint
ALTER TABLE public.cash_loans ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.cash_loans_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.closed_periods (
    id bigint NOT NULL,
    shop_id bigint NOT NULL,
    period_start date NOT NULL,
    period_end date NOT NULL,
    closed_at timestamp with time zone DEFAULT now() NOT NULL,
    closed_by uuid,
    reopened_at timestamp with time zone,
    reopened_by uuid,
    note text,
    CONSTRAINT closed_periods_range_valid CHECK ((period_end >= period_start))
);
--> statement-breakpoint
ALTER TABLE public.closed_periods ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.closed_periods_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.counter_revenue_lines (
    id bigint NOT NULL,
    daily_revenue_id bigint NOT NULL,
    line_id bigint NOT NULL,
    shop_id bigint NOT NULL,
    business_date date NOT NULL,
    amount_cents bigint NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    updated_by uuid,
    CONSTRAINT counter_revenue_lines_amount_non_negative CHECK ((amount_cents >= 0))
);
--> statement-breakpoint
ALTER TABLE public.counter_revenue_lines ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.counter_revenue_lines_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.daily_revenue (
    id bigint NOT NULL,
    shop_id bigint NOT NULL,
    business_date date NOT NULL,
    amount_cents bigint NOT NULL,
    notes text,
    version integer DEFAULT 1 NOT NULL,
    idempotency_key uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    updated_by uuid,
    voided_at timestamp with time zone,
    voided_by uuid,
    void_reason text,
    search_vector tsvector GENERATED ALWAYS AS ((setweight(to_tsvector('english'::regconfig, COALESCE(notes, ''::text)), 'A'::"char") || setweight(to_tsvector('english'::regconfig, COALESCE(void_reason, ''::text)), 'D'::"char"))) STORED,
    CONSTRAINT daily_revenue_amount_non_negative CHECK ((amount_cents >= 0))
);
--> statement-breakpoint
ALTER TABLE public.daily_revenue ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.daily_revenue_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.deferred_payments (
    id bigint NOT NULL,
    shop_id bigint NOT NULL,
    deferred_sale_id bigint NOT NULL,
    business_date date NOT NULL,
    amount_cents bigint NOT NULL,
    notes text,
    version integer DEFAULT 1 NOT NULL,
    idempotency_key uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    updated_by uuid,
    voided_at timestamp with time zone,
    voided_by uuid,
    void_reason text,
    search_vector tsvector GENERATED ALWAYS AS ((setweight(to_tsvector('english'::regconfig, COALESCE(notes, ''::text)), 'A'::"char") || setweight(to_tsvector('english'::regconfig, COALESCE(void_reason, ''::text)), 'D'::"char"))) STORED,
    CONSTRAINT deferred_payments_amount_positive CHECK ((amount_cents > 0))
);
--> statement-breakpoint
ALTER TABLE public.deferred_payments ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.deferred_payments_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.deferred_sales (
    id bigint NOT NULL,
    shop_id bigint NOT NULL,
    business_date date NOT NULL,
    buyer_id bigint NOT NULL,
    buyer_source_text text,
    brand_id bigint NOT NULL,
    brand_source_text text,
    variety_id bigint NOT NULL,
    variety_source_text text,
    product_id bigint NOT NULL,
    unit_cost_cents bigint,
    quantity integer NOT NULL,
    unit_price_cents bigint NOT NULL,
    total_cents bigint GENERATED ALWAYS AS ((quantity * unit_price_cents)) STORED,
    due_date date,
    written_off_at timestamp with time zone,
    write_off_reason text,
    notes text,
    version integer DEFAULT 1 NOT NULL,
    idempotency_key uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    updated_by uuid,
    voided_at timestamp with time zone,
    voided_by uuid,
    void_reason text,
    search_vector tsvector GENERATED ALWAYS AS (((setweight(to_tsvector('english'::regconfig, COALESCE(notes, ''::text)), 'A'::"char") || setweight(to_tsvector('english'::regconfig, ((((COALESCE(buyer_source_text, ''::text) || ' '::text) || COALESCE(brand_source_text, ''::text)) || ' '::text) || COALESCE(variety_source_text, ''::text))), 'B'::"char")) || setweight(to_tsvector('english'::regconfig, ((COALESCE(void_reason, ''::text) || ' '::text) || COALESCE(write_off_reason, ''::text))), 'D'::"char"))) STORED,
    size_id bigint NOT NULL,
    size_label text NOT NULL,
    size_amount numeric(10,3) NOT NULL,
    CONSTRAINT deferred_sales_cost_non_negative CHECK (((unit_cost_cents IS NULL) OR (unit_cost_cents >= 0))),
    CONSTRAINT deferred_sales_due_not_before_sale CHECK (((due_date IS NULL) OR (due_date >= business_date))),
    CONSTRAINT deferred_sales_price_positive CHECK ((unit_price_cents > 0)),
    CONSTRAINT deferred_sales_quantity_positive CHECK ((quantity > 0)),
    CONSTRAINT deferred_sales_size_amount_positive CHECK ((size_amount > (0)::numeric))
);
--> statement-breakpoint
ALTER TABLE public.deferred_sales ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.deferred_sales_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.expense_categories (
    id bigint NOT NULL,
    name text NOT NULL,
    normalized_key text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    merged_into bigint,
    sort_order integer DEFAULT 0 NOT NULL,
    pays_staff boolean DEFAULT false NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    system_key text,
    CONSTRAINT expense_categories_not_merged_into_self CHECK ((merged_into <> id)),
    CONSTRAINT expense_categories_system_key CHECK ((system_key = 'bad_debt'::text))
);
--> statement-breakpoint
ALTER TABLE public.expense_categories ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.expense_categories_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.expenses (
    id bigint NOT NULL,
    shop_id bigint NOT NULL,
    business_date date NOT NULL,
    amount_cents bigint NOT NULL,
    category_id bigint NOT NULL,
    notes text,
    cash_loan_id bigint,
    staff_id bigint,
    payee_id bigint,
    version integer DEFAULT 1 NOT NULL,
    idempotency_key uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    updated_by uuid,
    voided_at timestamp with time zone,
    voided_by uuid,
    void_reason text,
    search_vector tsvector GENERATED ALWAYS AS ((setweight(to_tsvector('english'::regconfig, COALESCE(notes, ''::text)), 'A'::"char") || setweight(to_tsvector('english'::regconfig, COALESCE(void_reason, ''::text)), 'D'::"char"))) STORED,
    CONSTRAINT expenses_amount_positive CHECK ((amount_cents > 0))
);
--> statement-breakpoint
ALTER TABLE public.expenses ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.expenses_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.loan_repayments (
    id bigint NOT NULL,
    shop_id bigint NOT NULL,
    cash_loan_id bigint NOT NULL,
    business_date date NOT NULL,
    amount_cents bigint NOT NULL,
    notes text,
    version integer DEFAULT 1 NOT NULL,
    idempotency_key uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    updated_by uuid,
    voided_at timestamp with time zone,
    voided_by uuid,
    void_reason text,
    CONSTRAINT loan_repayments_amount_positive CHECK ((amount_cents > 0))
);
--> statement-breakpoint
CREATE VIEW public.loan_interest_received AS
 SELECT shop_id,
    business_date,
    cash_loan_id,
    repayment_id,
    (GREATEST((0)::numeric, LEAST((amount_cents)::numeric, (repaid_to_date - (principal_cents)::numeric))))::bigint AS amount_cents
   FROM ( SELECT r.shop_id,
            r.business_date,
            r.cash_loan_id,
            r.id AS repayment_id,
            r.amount_cents,
            l.principal_cents,
            sum(r.amount_cents) OVER (PARTITION BY r.cash_loan_id ORDER BY r.business_date, r.id) AS repaid_to_date
           FROM (public.loan_repayments r
             JOIN public.cash_loans l ON ((l.id = r.cash_loan_id)))
          WHERE ((r.voided_at IS NULL) AND (l.voided_at IS NULL))) running
  WHERE (repaid_to_date > (principal_cents)::numeric);
--> statement-breakpoint
ALTER TABLE public.loan_repayments ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.loan_repayments_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.pack_receipts (
    id bigint NOT NULL,
    shop_id bigint NOT NULL,
    business_date date NOT NULL,
    brand_id bigint NOT NULL,
    variety_id bigint NOT NULL,
    variety_source_text text,
    expected_quantity integer NOT NULL,
    actual_quantity integer NOT NULL,
    notes text,
    version integer DEFAULT 1 NOT NULL,
    idempotency_key uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    updated_by uuid,
    voided_at timestamp with time zone,
    voided_by uuid,
    void_reason text,
    search_vector tsvector GENERATED ALWAYS AS (((setweight(to_tsvector('english'::regconfig, COALESCE(notes, ''::text)), 'A'::"char") || setweight(to_tsvector('english'::regconfig, COALESCE(variety_source_text, ''::text)), 'B'::"char")) || setweight(to_tsvector('english'::regconfig, COALESCE(void_reason, ''::text)), 'D'::"char"))) STORED,
    product_id bigint NOT NULL,
    size_id bigint NOT NULL,
    size_label text NOT NULL,
    size_amount numeric(10,3) NOT NULL,
    CONSTRAINT pack_receipts_actual_non_negative CHECK ((actual_quantity >= 0)),
    CONSTRAINT pack_receipts_expected_positive CHECK ((expected_quantity > 0)),
    CONSTRAINT pack_receipts_size_amount_positive CHECK ((size_amount > (0)::numeric))
);
--> statement-breakpoint
ALTER TABLE public.pack_receipts ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.pack_receipts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.payee_categories (
    id bigint NOT NULL,
    payee_id bigint NOT NULL,
    category_id bigint NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE public.payee_categories ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.payee_categories_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.payees (
    id bigint NOT NULL,
    name text NOT NULL,
    normalized_key text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    merged_into bigint,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT payees_not_merged_into_self CHECK ((merged_into <> id))
);
--> statement-breakpoint
ALTER TABLE public.payees ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.payees_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.product_sizes (
    id bigint NOT NULL,
    product_type_id bigint NOT NULL,
    label text NOT NULL,
    normalized_key text NOT NULL,
    amount numeric(10,3) NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    updated_by uuid,
    CONSTRAINT product_sizes_amount_positive CHECK ((amount > (0)::numeric))
);
--> statement-breakpoint
ALTER TABLE public.product_sizes ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.product_sizes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.products (
    id bigint NOT NULL,
    product_type_id bigint NOT NULL,
    brand_id bigint NOT NULL,
    variety_id bigint NOT NULL,
    cost_cents bigint,
    is_active boolean DEFAULT true NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    updated_by uuid,
    CONSTRAINT products_cost_non_negative CHECK (((cost_cents IS NULL) OR (cost_cents >= 0)))
);
--> statement-breakpoint
CREATE VIEW public.product_stock AS
 SELECT id AS product_id,
    public.product_on_hand(id) AS on_hand
   FROM public.products p;
--> statement-breakpoint
CREATE TABLE public.product_types (
    id bigint NOT NULL,
    name text NOT NULL,
    normalized_key text NOT NULL,
    unit_kind text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    updated_by uuid,
    CONSTRAINT product_types_unit_kind CHECK ((unit_kind = ANY (ARRAY['weight'::text, 'count'::text])))
);
--> statement-breakpoint
ALTER TABLE public.product_types ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.product_types_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
ALTER TABLE public.products ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.products_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.revenue_audit (
    id bigint NOT NULL,
    table_name text NOT NULL,
    row_id text NOT NULL,
    operation public.audit_operation NOT NULL,
    actor_id uuid,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    row_before jsonb,
    row_after jsonb,
    reason text,
    CONSTRAINT revenue_audit_reason_length CHECK ((char_length(reason) <= 1000))
);
--> statement-breakpoint
ALTER TABLE public.revenue_audit ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.revenue_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.revenue_lines (
    id bigint NOT NULL,
    shop_id bigint NOT NULL,
    name text NOT NULL,
    normalized_key text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE public.revenue_lines ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.revenue_lines_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.sessions (
    id bigint NOT NULL,
    token_hash text NOT NULL,
    user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    absolute_expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    revoked_reason text,
    shop_id bigint,
    user_agent text,
    ip_address text,
    CONSTRAINT sessions_expiry_ordering CHECK ((expires_at <= absolute_expires_at)),
    CONSTRAINT sessions_ip_address_len CHECK ((length(ip_address) <= 100)),
    CONSTRAINT sessions_user_agent_len CHECK ((length(user_agent) <= 512))
);
--> statement-breakpoint
ALTER TABLE public.sessions ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.sessions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.setup_code (
    id smallint DEFAULT 1 NOT NULL,
    code_hash text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    failed_count integer DEFAULT 0 NOT NULL,
    locked_until timestamp with time zone,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT setup_code_failed_count CHECK (((failed_count >= 0) AND (failed_count <= 4))),
    CONSTRAINT setup_code_single_row CHECK ((id = 1))
);
--> statement-breakpoint
CREATE TABLE public.shops (
    id bigint NOT NULL,
    name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    tone smallint NOT NULL,
    retired_at timestamp with time zone,
    retired_by uuid,
    version integer DEFAULT 1 NOT NULL,
    CONSTRAINT shops_name CHECK (((name = btrim(name)) AND ((char_length(name) >= 1) AND (char_length(name) <= 60)))),
    CONSTRAINT shops_tone CHECK (((tone >= 1) AND (tone <= 8)))
);
--> statement-breakpoint
ALTER TABLE public.shops ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.shops_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.staff (
    id bigint NOT NULL,
    name text NOT NULL,
    normalized_key text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    merged_into bigint,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT staff_not_merged_into_self CHECK ((merged_into <> id))
);
--> statement-breakpoint
ALTER TABLE public.staff ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.staff_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.stock_movements (
    id bigint NOT NULL,
    shop_id bigint NOT NULL,
    business_date date NOT NULL,
    product_id bigint NOT NULL,
    kind text NOT NULL,
    amount numeric(10,3) NOT NULL,
    cost_cents bigint,
    notes text,
    version integer DEFAULT 1 NOT NULL,
    idempotency_key uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    updated_by uuid,
    voided_at timestamp with time zone,
    voided_by uuid,
    void_reason text,
    CONSTRAINT stock_movements_adjustment_reason CHECK (((kind <> 'adjustment'::text) OR (length(btrim(COALESCE(notes, ''::text))) > 0))),
    CONSTRAINT stock_movements_amount CHECK ((((kind = 'receipt'::text) AND (amount > (0)::numeric)) OR ((kind = 'adjustment'::text) AND (amount <> (0)::numeric)))),
    CONSTRAINT stock_movements_cost_on_receipt CHECK (((cost_cents IS NULL) OR ((kind = 'receipt'::text) AND (cost_cents >= 0)))),
    CONSTRAINT stock_movements_kind CHECK ((kind = ANY (ARRAY['receipt'::text, 'adjustment'::text])))
);
--> statement-breakpoint
ALTER TABLE public.stock_movements ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.stock_movements_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
CREATE TABLE public.varieties (
    id bigint NOT NULL,
    canonical_name text NOT NULL,
    normalized_key text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    merged_into bigint,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT varieties_not_merged_into_self CHECK ((merged_into <> id))
);
--> statement-breakpoint
ALTER TABLE public.varieties ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.varieties_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
--> statement-breakpoint
ALTER TABLE ONLY public.activity_log
    ADD CONSTRAINT activity_log_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.app_users
    ADD CONSTRAINT app_users_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.auth_events
    ADD CONSTRAINT auth_events_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.backup_runs
    ADD CONSTRAINT backup_runs_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.brands
    ADD CONSTRAINT brands_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.bulk_sales
    ADD CONSTRAINT bulk_sales_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.business_logos
    ADD CONSTRAINT business_logos_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.business_settings
    ADD CONSTRAINT business_settings_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.buyers
    ADD CONSTRAINT buyers_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.cash_loans
    ADD CONSTRAINT cash_loans_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.closed_periods
    ADD CONSTRAINT closed_periods_no_overlap EXCLUDE USING gist (shop_id WITH =, daterange(period_start, period_end, '[]'::text) WITH &&) WHERE ((reopened_at IS NULL));
--> statement-breakpoint
ALTER TABLE ONLY public.closed_periods
    ADD CONSTRAINT closed_periods_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.counter_revenue_lines
    ADD CONSTRAINT counter_revenue_lines_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.daily_revenue
    ADD CONSTRAINT daily_revenue_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.deferred_payments
    ADD CONSTRAINT deferred_payments_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.deferred_sales
    ADD CONSTRAINT deferred_sales_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.expense_categories
    ADD CONSTRAINT expense_categories_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.loan_repayments
    ADD CONSTRAINT loan_repayments_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pack_receipts
    ADD CONSTRAINT pack_receipts_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.payee_categories
    ADD CONSTRAINT payee_categories_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.payees
    ADD CONSTRAINT payees_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.product_sizes
    ADD CONSTRAINT product_sizes_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.product_types
    ADD CONSTRAINT product_types_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.revenue_audit
    ADD CONSTRAINT revenue_audit_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.revenue_lines
    ADD CONSTRAINT revenue_lines_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.setup_code
    ADD CONSTRAINT setup_code_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.shops
    ADD CONSTRAINT shops_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.staff
    ADD CONSTRAINT staff_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.varieties
    ADD CONSTRAINT varieties_pkey PRIMARY KEY (id);
--> statement-breakpoint
CREATE INDEX activity_log_action_idx ON public.activity_log USING btree (action);
--> statement-breakpoint
CREATE INDEX activity_log_actor_idx ON public.activity_log USING btree (actor_id);
--> statement-breakpoint
CREATE INDEX activity_log_time_idx ON public.activity_log USING btree (occurred_at);
--> statement-breakpoint
CREATE UNIQUE INDEX app_users_email_key ON public.app_users USING btree (lower(email));
--> statement-breakpoint
CREATE INDEX auth_events_time_idx ON public.auth_events USING btree (occurred_at);
--> statement-breakpoint
CREATE INDEX auth_events_user_idx ON public.auth_events USING btree (user_id);
--> statement-breakpoint
CREATE INDEX backup_runs_started_idx ON public.backup_runs USING btree (started_at);
--> statement-breakpoint
CREATE INDEX backup_runs_status_idx ON public.backup_runs USING btree (status);
--> statement-breakpoint
CREATE UNIQUE INDEX brands_key_uq ON public.brands USING btree (normalized_key);
--> statement-breakpoint
CREATE INDEX bulk_sales_brand_idx ON public.bulk_sales USING btree (brand_id);
--> statement-breakpoint
CREATE INDEX bulk_sales_date_idx ON public.bulk_sales USING btree (business_date);
--> statement-breakpoint
CREATE UNIQUE INDEX bulk_sales_idempotency_uq ON public.bulk_sales USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);
--> statement-breakpoint
CREATE INDEX bulk_sales_product_idx ON public.bulk_sales USING btree (product_id);
--> statement-breakpoint
CREATE INDEX bulk_sales_variety_idx ON public.bulk_sales USING btree (variety_id);
--> statement-breakpoint
CREATE UNIQUE INDEX buyers_shop_id_uq ON public.buyers USING btree (shop_id, id);
--> statement-breakpoint
CREATE UNIQUE INDEX buyers_shop_key_uq ON public.buyers USING btree (shop_id, normalized_key);
--> statement-breakpoint
CREATE INDEX cash_loans_buyer_idx ON public.cash_loans USING btree (buyer_id);
--> statement-breakpoint
CREATE INDEX cash_loans_date_idx ON public.cash_loans USING btree (business_date);
--> statement-breakpoint
CREATE UNIQUE INDEX cash_loans_idempotency_uq ON public.cash_loans USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);
--> statement-breakpoint
CREATE INDEX closed_periods_lookup_idx ON public.closed_periods USING btree (shop_id, period_start, period_end);
--> statement-breakpoint
CREATE INDEX counter_revenue_lines_date_idx ON public.counter_revenue_lines USING btree (business_date);
--> statement-breakpoint
CREATE UNIQUE INDEX counter_revenue_lines_day_line_uq ON public.counter_revenue_lines USING btree (daily_revenue_id, line_id);
--> statement-breakpoint
CREATE INDEX daily_revenue_date_idx ON public.daily_revenue USING btree (business_date);
--> statement-breakpoint
CREATE UNIQUE INDEX daily_revenue_id_shop_date_uq ON public.daily_revenue USING btree (id, shop_id, business_date);
--> statement-breakpoint
CREATE UNIQUE INDEX daily_revenue_idempotency_uq ON public.daily_revenue USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);
--> statement-breakpoint
CREATE INDEX daily_revenue_search_idx ON public.daily_revenue USING gin (search_vector);
--> statement-breakpoint
CREATE INDEX daily_revenue_shop_date_idx ON public.daily_revenue USING btree (shop_id, business_date);
--> statement-breakpoint
CREATE UNIQUE INDEX daily_revenue_shop_date_uq ON public.daily_revenue USING btree (shop_id, business_date) WHERE (voided_at IS NULL);
--> statement-breakpoint
CREATE INDEX deferred_payments_date_idx ON public.deferred_payments USING btree (business_date);
--> statement-breakpoint
CREATE UNIQUE INDEX deferred_payments_idempotency_uq ON public.deferred_payments USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);
--> statement-breakpoint
CREATE INDEX deferred_payments_sale_idx ON public.deferred_payments USING btree (deferred_sale_id);
--> statement-breakpoint
CREATE INDEX deferred_payments_search_idx ON public.deferred_payments USING gin (search_vector);
--> statement-breakpoint
CREATE INDEX deferred_payments_shop_date_idx ON public.deferred_payments USING btree (shop_id, business_date);
--> statement-breakpoint
CREATE INDEX deferred_sales_buyer_idx ON public.deferred_sales USING btree (buyer_id);
--> statement-breakpoint
CREATE INDEX deferred_sales_date_idx ON public.deferred_sales USING btree (business_date);
--> statement-breakpoint
CREATE INDEX deferred_sales_due_idx ON public.deferred_sales USING btree (due_date);
--> statement-breakpoint
CREATE UNIQUE INDEX deferred_sales_idempotency_uq ON public.deferred_sales USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);
--> statement-breakpoint
CREATE INDEX deferred_sales_product_idx ON public.deferred_sales USING btree (product_id);
--> statement-breakpoint
CREATE INDEX deferred_sales_search_idx ON public.deferred_sales USING gin (search_vector);
--> statement-breakpoint
CREATE INDEX deferred_sales_shop_date_idx ON public.deferred_sales USING btree (shop_id, business_date);
--> statement-breakpoint
CREATE UNIQUE INDEX expense_categories_key_uq ON public.expense_categories USING btree (normalized_key);
--> statement-breakpoint
CREATE UNIQUE INDEX expense_categories_system_key_uq ON public.expense_categories USING btree (system_key);
--> statement-breakpoint
CREATE UNIQUE INDEX expenses_cash_loan_uq ON public.expenses USING btree (cash_loan_id) WHERE (cash_loan_id IS NOT NULL);
--> statement-breakpoint
CREATE INDEX expenses_category_idx ON public.expenses USING btree (category_id);
--> statement-breakpoint
CREATE INDEX expenses_date_idx ON public.expenses USING btree (business_date);
--> statement-breakpoint
CREATE UNIQUE INDEX expenses_idempotency_uq ON public.expenses USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);
--> statement-breakpoint
CREATE INDEX expenses_payee_idx ON public.expenses USING btree (payee_id);
--> statement-breakpoint
CREATE INDEX expenses_search_idx ON public.expenses USING gin (search_vector);
--> statement-breakpoint
CREATE INDEX expenses_shop_date_idx ON public.expenses USING btree (shop_id, business_date);
--> statement-breakpoint
CREATE INDEX expenses_staff_idx ON public.expenses USING btree (staff_id);
--> statement-breakpoint
CREATE INDEX loan_repayments_date_idx ON public.loan_repayments USING btree (business_date);
--> statement-breakpoint
CREATE UNIQUE INDEX loan_repayments_idempotency_uq ON public.loan_repayments USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);
--> statement-breakpoint
CREATE INDEX loan_repayments_loan_idx ON public.loan_repayments USING btree (cash_loan_id);
--> statement-breakpoint
CREATE INDEX pack_receipts_brand_idx ON public.pack_receipts USING btree (brand_id);
--> statement-breakpoint
CREATE INDEX pack_receipts_date_idx ON public.pack_receipts USING btree (business_date);
--> statement-breakpoint
CREATE UNIQUE INDEX pack_receipts_idempotency_uq ON public.pack_receipts USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);
--> statement-breakpoint
CREATE INDEX pack_receipts_product_idx ON public.pack_receipts USING btree (product_id);
--> statement-breakpoint
CREATE INDEX pack_receipts_search_idx ON public.pack_receipts USING gin (search_vector);
--> statement-breakpoint
CREATE INDEX pack_receipts_shop_date_idx ON public.pack_receipts USING btree (shop_id, business_date);
--> statement-breakpoint
CREATE INDEX pack_receipts_variety_idx ON public.pack_receipts USING btree (variety_id);
--> statement-breakpoint
CREATE INDEX payee_categories_category_idx ON public.payee_categories USING btree (category_id);
--> statement-breakpoint
CREATE UNIQUE INDEX payee_categories_pair_uq ON public.payee_categories USING btree (payee_id, category_id);
--> statement-breakpoint
CREATE UNIQUE INDEX payees_key_uq ON public.payees USING btree (normalized_key);
--> statement-breakpoint
CREATE UNIQUE INDEX product_sizes_type_key_uq ON public.product_sizes USING btree (product_type_id, normalized_key);
--> statement-breakpoint
CREATE UNIQUE INDEX product_types_key_uq ON public.product_types USING btree (normalized_key);
--> statement-breakpoint
CREATE INDEX products_brand_idx ON public.products USING btree (brand_id);
--> statement-breakpoint
CREATE UNIQUE INDEX products_identity_uq ON public.products USING btree (product_type_id, brand_id, variety_id);
--> statement-breakpoint
CREATE INDEX products_variety_idx ON public.products USING btree (variety_id);
--> statement-breakpoint
CREATE INDEX revenue_audit_row_idx ON public.revenue_audit USING btree (table_name, row_id);
--> statement-breakpoint
CREATE INDEX revenue_audit_time_idx ON public.revenue_audit USING btree (occurred_at);
--> statement-breakpoint
CREATE UNIQUE INDEX revenue_lines_shop_id_uq ON public.revenue_lines USING btree (shop_id, id);
--> statement-breakpoint
CREATE UNIQUE INDEX revenue_lines_shop_key_uq ON public.revenue_lines USING btree (shop_id, normalized_key);
--> statement-breakpoint
CREATE INDEX sessions_expiry_idx ON public.sessions USING btree (expires_at);
--> statement-breakpoint
CREATE UNIQUE INDEX sessions_token_hash_uq ON public.sessions USING btree (token_hash);
--> statement-breakpoint
CREATE INDEX sessions_user_idx ON public.sessions USING btree (user_id);
--> statement-breakpoint
CREATE UNIQUE INDEX shops_name_uq ON public.shops USING btree (lower(name));
--> statement-breakpoint
CREATE UNIQUE INDEX staff_key_uq ON public.staff USING btree (normalized_key);
--> statement-breakpoint
CREATE INDEX stock_movements_date_idx ON public.stock_movements USING btree (business_date);
--> statement-breakpoint
CREATE UNIQUE INDEX stock_movements_idempotency_uq ON public.stock_movements USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);
--> statement-breakpoint
CREATE INDEX stock_movements_product_idx ON public.stock_movements USING btree (product_id);
--> statement-breakpoint
CREATE UNIQUE INDEX varieties_key_uq ON public.varieties USING btree (normalized_key);
--> statement-breakpoint
CREATE TRIGGER activity_log_immutable BEFORE DELETE OR UPDATE ON public.activity_log FOR EACH ROW EXECUTE FUNCTION public.block_activity_mutation();
--> statement-breakpoint
CREATE TRIGGER app_users_audit AFTER INSERT OR DELETE OR UPDATE ON public.app_users FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER app_users_last_owner BEFORE DELETE OR UPDATE ON public.app_users FOR EACH ROW EXECUTE FUNCTION public.enforce_last_owner();
--> statement-breakpoint
CREATE TRIGGER auth_events_immutable BEFORE DELETE OR UPDATE ON public.auth_events FOR EACH ROW EXECUTE FUNCTION public.block_auth_event_mutation();
--> statement-breakpoint
CREATE TRIGGER brands_audit AFTER INSERT OR DELETE OR UPDATE ON public.brands FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER brands_initial_version BEFORE INSERT ON public.brands FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER brands_version BEFORE UPDATE ON public.brands FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER bulk_sales_audit AFTER INSERT OR DELETE OR UPDATE ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER bulk_sales_closed_period BEFORE INSERT OR UPDATE ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_closed_period();
--> statement-breakpoint
CREATE TRIGGER bulk_sales_feature BEFORE INSERT ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_feature_enabled('stock');
--> statement-breakpoint
CREATE TRIGGER bulk_sales_follow_product BEFORE INSERT OR UPDATE ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.sale_follows_product();
--> statement-breakpoint
CREATE TRIGGER bulk_sales_initial_version BEFORE INSERT ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER bulk_sales_no_delete BEFORE DELETE ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();
--> statement-breakpoint
CREATE TRIGGER bulk_sales_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();
--> statement-breakpoint
CREATE TRIGGER bulk_sales_stock AFTER INSERT OR UPDATE ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_product_stock();
--> statement-breakpoint
CREATE TRIGGER bulk_sales_version BEFORE UPDATE ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER business_logos_audit AFTER INSERT ON public.business_logos FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER business_logos_rules BEFORE INSERT OR DELETE OR UPDATE ON public.business_logos FOR EACH ROW EXECUTE FUNCTION public.enforce_business_logo();
--> statement-breakpoint
CREATE TRIGGER business_settings_audit AFTER INSERT OR DELETE OR UPDATE ON public.business_settings FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER business_settings_initial_version BEFORE INSERT ON public.business_settings FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER business_settings_no_delete BEFORE DELETE ON public.business_settings FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();
--> statement-breakpoint
CREATE TRIGGER business_settings_rules BEFORE INSERT OR UPDATE ON public.business_settings FOR EACH ROW EXECUTE FUNCTION public.enforce_business_settings();
--> statement-breakpoint
CREATE TRIGGER business_settings_rules_features BEFORE INSERT OR UPDATE ON public.business_settings FOR EACH ROW EXECUTE FUNCTION public.enforce_business_features();
--> statement-breakpoint
CREATE TRIGGER business_settings_version BEFORE UPDATE ON public.business_settings FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER buyers_audit AFTER INSERT OR DELETE OR UPDATE ON public.buyers FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER buyers_initial_version BEFORE INSERT ON public.buyers FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER buyers_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.buyers FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();
--> statement-breakpoint
CREATE TRIGGER buyers_version BEFORE UPDATE ON public.buyers FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER cash_loans_audit AFTER INSERT OR DELETE OR UPDATE ON public.cash_loans FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER cash_loans_feature BEFORE INSERT ON public.cash_loans FOR EACH ROW EXECUTE FUNCTION public.enforce_feature_enabled('loans');
--> statement-breakpoint
CREATE TRIGGER cash_loans_initial_version BEFORE INSERT ON public.cash_loans FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER cash_loans_no_delete BEFORE DELETE ON public.cash_loans FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();
--> statement-breakpoint
CREATE TRIGGER cash_loans_repayment_guard BEFORE UPDATE ON public.cash_loans FOR EACH ROW EXECUTE FUNCTION public.enforce_cash_loan_change();
--> statement-breakpoint
CREATE TRIGGER cash_loans_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.cash_loans FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();
--> statement-breakpoint
CREATE TRIGGER cash_loans_version BEFORE UPDATE ON public.cash_loans FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER closed_periods_audit AFTER INSERT OR DELETE OR UPDATE ON public.closed_periods FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER counter_revenue_lines_audit AFTER INSERT OR DELETE OR UPDATE ON public.counter_revenue_lines FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER counter_revenue_lines_closed_period BEFORE INSERT OR UPDATE ON public.counter_revenue_lines FOR EACH ROW EXECUTE FUNCTION public.enforce_closed_period();
--> statement-breakpoint
CREATE TRIGGER counter_revenue_lines_initial_version BEFORE INSERT ON public.counter_revenue_lines FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER counter_revenue_lines_no_delete BEFORE DELETE ON public.counter_revenue_lines FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER counter_revenue_lines_total AFTER INSERT OR UPDATE ON public.counter_revenue_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.enforce_counter_lines_total();
--> statement-breakpoint
CREATE TRIGGER counter_revenue_lines_version BEFORE UPDATE ON public.counter_revenue_lines FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER daily_revenue_audit AFTER INSERT OR DELETE OR UPDATE ON public.daily_revenue FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER daily_revenue_closed_period BEFORE INSERT OR UPDATE ON public.daily_revenue FOR EACH ROW EXECUTE FUNCTION public.enforce_closed_period();
--> statement-breakpoint
CREATE TRIGGER daily_revenue_initial_version BEFORE INSERT ON public.daily_revenue FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER daily_revenue_lines_total AFTER UPDATE OF amount_cents ON public.daily_revenue DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.enforce_counter_lines_total();
--> statement-breakpoint
CREATE TRIGGER daily_revenue_no_delete BEFORE DELETE ON public.daily_revenue FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();
--> statement-breakpoint
CREATE TRIGGER daily_revenue_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.daily_revenue FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();
--> statement-breakpoint
CREATE TRIGGER daily_revenue_version BEFORE UPDATE ON public.daily_revenue FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER deferred_payments_audit AFTER INSERT OR DELETE OR UPDATE ON public.deferred_payments FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER deferred_payments_closed_period BEFORE INSERT OR UPDATE ON public.deferred_payments FOR EACH ROW EXECUTE FUNCTION public.enforce_closed_period();
--> statement-breakpoint
CREATE TRIGGER deferred_payments_feature BEFORE INSERT ON public.deferred_payments FOR EACH ROW EXECUTE FUNCTION public.enforce_feature_enabled('credit');
--> statement-breakpoint
CREATE TRIGGER deferred_payments_initial_version BEFORE INSERT ON public.deferred_payments FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER deferred_payments_no_delete BEFORE DELETE ON public.deferred_payments FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();
--> statement-breakpoint
CREATE TRIGGER deferred_payments_not_overpaid BEFORE INSERT OR UPDATE ON public.deferred_payments FOR EACH ROW EXECUTE FUNCTION public.enforce_deferred_payment();
--> statement-breakpoint
CREATE TRIGGER deferred_payments_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.deferred_payments FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();
--> statement-breakpoint
CREATE TRIGGER deferred_payments_version BEFORE UPDATE ON public.deferred_payments FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER deferred_sales_audit AFTER INSERT OR DELETE OR UPDATE ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER deferred_sales_feature BEFORE INSERT ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_feature_enabled('credit');
--> statement-breakpoint
CREATE TRIGGER deferred_sales_follow_product BEFORE INSERT OR UPDATE ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.sale_follows_product();
--> statement-breakpoint
CREATE TRIGGER deferred_sales_initial_version BEFORE INSERT ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER deferred_sales_no_delete BEFORE DELETE ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();
--> statement-breakpoint
CREATE TRIGGER deferred_sales_payment_guard BEFORE UPDATE ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_deferred_sale_change();
--> statement-breakpoint
CREATE TRIGGER deferred_sales_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();
--> statement-breakpoint
CREATE TRIGGER deferred_sales_stock AFTER INSERT OR UPDATE ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_product_stock();
--> statement-breakpoint
CREATE TRIGGER deferred_sales_version BEFORE UPDATE ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER expense_categories_audit AFTER INSERT OR DELETE OR UPDATE ON public.expense_categories FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER expense_categories_initial_version BEFORE INSERT ON public.expense_categories FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER expense_categories_system_key BEFORE INSERT OR UPDATE ON public.expense_categories FOR EACH ROW EXECUTE FUNCTION public.enforce_category_system_key();
--> statement-breakpoint
CREATE TRIGGER expense_categories_version BEFORE UPDATE ON public.expense_categories FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER expenses_audit AFTER INSERT OR DELETE OR UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER expenses_bad_debt_unchanged BEFORE UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.enforce_bad_debt_unchanged();
--> statement-breakpoint
CREATE TRIGGER expenses_closed_period BEFORE INSERT OR UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.enforce_closed_period();
--> statement-breakpoint
CREATE TRIGGER expenses_initial_version BEFORE INSERT ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER expenses_no_delete BEFORE DELETE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();
--> statement-breakpoint
CREATE TRIGGER expenses_payee BEFORE INSERT OR UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.enforce_expense_payee();
--> statement-breakpoint
CREATE TRIGGER expenses_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();
--> statement-breakpoint
CREATE TRIGGER expenses_staff BEFORE INSERT OR UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.enforce_expense_staff();
--> statement-breakpoint
CREATE TRIGGER expenses_version BEFORE UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER loan_repayments_audit AFTER INSERT OR DELETE OR UPDATE ON public.loan_repayments FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER loan_repayments_closed_period BEFORE INSERT OR UPDATE ON public.loan_repayments FOR EACH ROW EXECUTE FUNCTION public.enforce_closed_period();
--> statement-breakpoint
CREATE TRIGGER loan_repayments_feature BEFORE INSERT ON public.loan_repayments FOR EACH ROW EXECUTE FUNCTION public.enforce_feature_enabled('loans');
--> statement-breakpoint
CREATE TRIGGER loan_repayments_initial_version BEFORE INSERT ON public.loan_repayments FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER loan_repayments_no_delete BEFORE DELETE ON public.loan_repayments FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();
--> statement-breakpoint
CREATE TRIGGER loan_repayments_not_overpaid BEFORE INSERT OR UPDATE ON public.loan_repayments FOR EACH ROW EXECUTE FUNCTION public.enforce_loan_repayment();
--> statement-breakpoint
CREATE TRIGGER loan_repayments_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.loan_repayments FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();
--> statement-breakpoint
CREATE TRIGGER loan_repayments_version BEFORE UPDATE ON public.loan_repayments FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER pack_receipts_audit AFTER INSERT OR DELETE OR UPDATE ON public.pack_receipts FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER pack_receipts_feature BEFORE INSERT ON public.pack_receipts FOR EACH ROW EXECUTE FUNCTION public.enforce_feature_enabled('packs');
--> statement-breakpoint
CREATE TRIGGER pack_receipts_follow_product BEFORE INSERT OR UPDATE ON public.pack_receipts FOR EACH ROW EXECUTE FUNCTION public.sale_follows_product();
--> statement-breakpoint
CREATE TRIGGER pack_receipts_initial_version BEFORE INSERT ON public.pack_receipts FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER pack_receipts_no_delete BEFORE DELETE ON public.pack_receipts FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();
--> statement-breakpoint
CREATE TRIGGER pack_receipts_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.pack_receipts FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();
--> statement-breakpoint
CREATE TRIGGER pack_receipts_version BEFORE UPDATE ON public.pack_receipts FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER payee_categories_audit AFTER INSERT OR DELETE OR UPDATE ON public.payee_categories FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER payee_categories_initial_version BEFORE INSERT ON public.payee_categories FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER payee_categories_version BEFORE UPDATE ON public.payee_categories FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER payees_audit AFTER INSERT OR DELETE OR UPDATE ON public.payees FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER payees_initial_version BEFORE INSERT ON public.payees FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER payees_version BEFORE UPDATE ON public.payees FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER product_sizes_audit AFTER INSERT OR DELETE OR UPDATE ON public.product_sizes FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER product_sizes_initial_version BEFORE INSERT ON public.product_sizes FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER product_sizes_no_delete BEFORE DELETE ON public.product_sizes FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();
--> statement-breakpoint
CREATE TRIGGER product_sizes_rules BEFORE INSERT OR UPDATE ON public.product_sizes FOR EACH ROW EXECUTE FUNCTION public.enforce_product_size();
--> statement-breakpoint
CREATE TRIGGER product_sizes_version BEFORE UPDATE ON public.product_sizes FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER product_types_audit AFTER INSERT OR DELETE OR UPDATE ON public.product_types FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER product_types_count_size AFTER INSERT ON public.product_types FOR EACH ROW EXECUTE FUNCTION public.add_count_type_size();
--> statement-breakpoint
CREATE TRIGGER product_types_initial_version BEFORE INSERT ON public.product_types FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER product_types_no_delete BEFORE DELETE ON public.product_types FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();
--> statement-breakpoint
CREATE TRIGGER product_types_rules BEFORE UPDATE ON public.product_types FOR EACH ROW EXECUTE FUNCTION public.enforce_product_type();
--> statement-breakpoint
CREATE TRIGGER product_types_version BEFORE UPDATE ON public.product_types FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER products_audit AFTER INSERT OR DELETE OR UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER products_initial_version BEFORE INSERT ON public.products FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER products_no_delete BEFORE DELETE ON public.products FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();
--> statement-breakpoint
CREATE TRIGGER products_rules BEFORE UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION public.enforce_product_type_fixed();
--> statement-breakpoint
CREATE TRIGGER products_version BEFORE UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER revenue_audit_immutable BEFORE DELETE OR UPDATE ON public.revenue_audit FOR EACH ROW EXECUTE FUNCTION public.block_audit_mutation();
--> statement-breakpoint
CREATE TRIGGER revenue_lines_audit AFTER INSERT OR DELETE OR UPDATE ON public.revenue_lines FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER revenue_lines_initial_version BEFORE INSERT ON public.revenue_lines FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER revenue_lines_rules BEFORE INSERT OR UPDATE ON public.revenue_lines FOR EACH ROW EXECUTE FUNCTION public.enforce_revenue_line_rules();
--> statement-breakpoint
CREATE TRIGGER revenue_lines_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.revenue_lines FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();
--> statement-breakpoint
CREATE TRIGGER revenue_lines_version BEFORE UPDATE ON public.revenue_lines FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER setup_code_audit AFTER INSERT OR DELETE OR UPDATE ON public.setup_code FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER setup_code_no_delete BEFORE DELETE ON public.setup_code FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();
--> statement-breakpoint
CREATE TRIGGER shops_audit AFTER INSERT OR DELETE OR UPDATE ON public.shops FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER shops_initial_version BEFORE INSERT ON public.shops FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER shops_rules BEFORE INSERT OR UPDATE ON public.shops FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_rules();
--> statement-breakpoint
CREATE TRIGGER shops_version BEFORE UPDATE ON public.shops FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER staff_audit AFTER INSERT OR DELETE OR UPDATE ON public.staff FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER staff_initial_version BEFORE INSERT ON public.staff FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER staff_version BEFORE UPDATE ON public.staff FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER stock_movements_audit AFTER INSERT OR DELETE OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER stock_movements_feature BEFORE INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.enforce_feature_enabled('stock');
--> statement-breakpoint
CREATE TRIGGER stock_movements_initial_version BEFORE INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER stock_movements_no_delete BEFORE DELETE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();
--> statement-breakpoint
CREATE TRIGGER stock_movements_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();
--> statement-breakpoint
CREATE TRIGGER stock_movements_stock AFTER INSERT OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.enforce_product_stock();
--> statement-breakpoint
CREATE TRIGGER stock_movements_unit BEFORE INSERT OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.enforce_movement_unit();
--> statement-breakpoint
CREATE TRIGGER stock_movements_version BEFORE UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
CREATE TRIGGER varieties_audit AFTER INSERT OR DELETE OR UPDATE ON public.varieties FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER varieties_initial_version BEFORE INSERT ON public.varieties FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();
--> statement-breakpoint
CREATE TRIGGER varieties_version BEFORE UPDATE ON public.varieties FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();
--> statement-breakpoint
ALTER TABLE ONLY public.activity_log
    ADD CONSTRAINT activity_log_actor_id_app_users_id_fk FOREIGN KEY (actor_id) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.auth_events
    ADD CONSTRAINT auth_events_user_id_app_users_id_fk FOREIGN KEY (user_id) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.brands
    ADD CONSTRAINT brands_merged_into_brands_id_fk FOREIGN KEY (merged_into) REFERENCES public.brands(id);
--> statement-breakpoint
ALTER TABLE ONLY public.bulk_sales
    ADD CONSTRAINT bulk_sales_brand_id_brands_id_fk FOREIGN KEY (brand_id) REFERENCES public.brands(id);
--> statement-breakpoint
ALTER TABLE ONLY public.bulk_sales
    ADD CONSTRAINT bulk_sales_created_by_app_users_id_fk FOREIGN KEY (created_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.bulk_sales
    ADD CONSTRAINT bulk_sales_product_id_products_id_fk FOREIGN KEY (product_id) REFERENCES public.products(id);
--> statement-breakpoint
ALTER TABLE ONLY public.bulk_sales
    ADD CONSTRAINT bulk_sales_shop_id_shops_id_fk FOREIGN KEY (shop_id) REFERENCES public.shops(id);
--> statement-breakpoint
ALTER TABLE ONLY public.bulk_sales
    ADD CONSTRAINT bulk_sales_size_id_product_sizes_id_fk FOREIGN KEY (size_id) REFERENCES public.product_sizes(id);
--> statement-breakpoint
ALTER TABLE ONLY public.bulk_sales
    ADD CONSTRAINT bulk_sales_updated_by_app_users_id_fk FOREIGN KEY (updated_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.bulk_sales
    ADD CONSTRAINT bulk_sales_variety_id_varieties_id_fk FOREIGN KEY (variety_id) REFERENCES public.varieties(id);
--> statement-breakpoint
ALTER TABLE ONLY public.bulk_sales
    ADD CONSTRAINT bulk_sales_voided_by_app_users_id_fk FOREIGN KEY (voided_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.business_logos
    ADD CONSTRAINT business_logos_created_by_app_users_id_fk FOREIGN KEY (created_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.business_settings
    ADD CONSTRAINT business_settings_created_by_app_users_id_fk FOREIGN KEY (created_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.business_settings
    ADD CONSTRAINT business_settings_logo_id_business_logos_id_fk FOREIGN KEY (logo_id) REFERENCES public.business_logos(id);
--> statement-breakpoint
ALTER TABLE ONLY public.business_settings
    ADD CONSTRAINT business_settings_updated_by_app_users_id_fk FOREIGN KEY (updated_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.buyers
    ADD CONSTRAINT buyers_merged_into_buyers_id_fk FOREIGN KEY (merged_into) REFERENCES public.buyers(id);
--> statement-breakpoint
ALTER TABLE ONLY public.buyers
    ADD CONSTRAINT buyers_shop_id_shops_id_fk FOREIGN KEY (shop_id) REFERENCES public.shops(id);
--> statement-breakpoint
ALTER TABLE ONLY public.cash_loans
    ADD CONSTRAINT cash_loans_buyer_id_buyers_id_fk FOREIGN KEY (buyer_id) REFERENCES public.buyers(id);
--> statement-breakpoint
ALTER TABLE ONLY public.cash_loans
    ADD CONSTRAINT cash_loans_buyer_same_shop_fk FOREIGN KEY (shop_id, buyer_id) REFERENCES public.buyers(shop_id, id);
--> statement-breakpoint
ALTER TABLE ONLY public.cash_loans
    ADD CONSTRAINT cash_loans_created_by_app_users_id_fk FOREIGN KEY (created_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.cash_loans
    ADD CONSTRAINT cash_loans_shop_id_shops_id_fk FOREIGN KEY (shop_id) REFERENCES public.shops(id);
--> statement-breakpoint
ALTER TABLE ONLY public.cash_loans
    ADD CONSTRAINT cash_loans_updated_by_app_users_id_fk FOREIGN KEY (updated_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.cash_loans
    ADD CONSTRAINT cash_loans_voided_by_app_users_id_fk FOREIGN KEY (voided_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.closed_periods
    ADD CONSTRAINT closed_periods_closed_by_app_users_id_fk FOREIGN KEY (closed_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.closed_periods
    ADD CONSTRAINT closed_periods_reopened_by_app_users_id_fk FOREIGN KEY (reopened_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.closed_periods
    ADD CONSTRAINT closed_periods_shop_id_shops_id_fk FOREIGN KEY (shop_id) REFERENCES public.shops(id);
--> statement-breakpoint
ALTER TABLE ONLY public.counter_revenue_lines
    ADD CONSTRAINT counter_revenue_lines_created_by_app_users_id_fk FOREIGN KEY (created_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.counter_revenue_lines
    ADD CONSTRAINT counter_revenue_lines_day_fk FOREIGN KEY (daily_revenue_id, shop_id, business_date) REFERENCES public.daily_revenue(id, shop_id, business_date);
--> statement-breakpoint
ALTER TABLE ONLY public.counter_revenue_lines
    ADD CONSTRAINT counter_revenue_lines_line_fk FOREIGN KEY (shop_id, line_id) REFERENCES public.revenue_lines(shop_id, id);
--> statement-breakpoint
ALTER TABLE ONLY public.counter_revenue_lines
    ADD CONSTRAINT counter_revenue_lines_shop_id_shops_id_fk FOREIGN KEY (shop_id) REFERENCES public.shops(id);
--> statement-breakpoint
ALTER TABLE ONLY public.counter_revenue_lines
    ADD CONSTRAINT counter_revenue_lines_updated_by_app_users_id_fk FOREIGN KEY (updated_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.daily_revenue
    ADD CONSTRAINT daily_revenue_created_by_app_users_id_fk FOREIGN KEY (created_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.daily_revenue
    ADD CONSTRAINT daily_revenue_shop_id_shops_id_fk FOREIGN KEY (shop_id) REFERENCES public.shops(id);
--> statement-breakpoint
ALTER TABLE ONLY public.daily_revenue
    ADD CONSTRAINT daily_revenue_updated_by_app_users_id_fk FOREIGN KEY (updated_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.daily_revenue
    ADD CONSTRAINT daily_revenue_voided_by_app_users_id_fk FOREIGN KEY (voided_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.deferred_payments
    ADD CONSTRAINT deferred_payments_created_by_app_users_id_fk FOREIGN KEY (created_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.deferred_payments
    ADD CONSTRAINT deferred_payments_deferred_sale_id_deferred_sales_id_fk FOREIGN KEY (deferred_sale_id) REFERENCES public.deferred_sales(id);
--> statement-breakpoint
ALTER TABLE ONLY public.deferred_payments
    ADD CONSTRAINT deferred_payments_shop_id_shops_id_fk FOREIGN KEY (shop_id) REFERENCES public.shops(id);
--> statement-breakpoint
ALTER TABLE ONLY public.deferred_payments
    ADD CONSTRAINT deferred_payments_updated_by_app_users_id_fk FOREIGN KEY (updated_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.deferred_payments
    ADD CONSTRAINT deferred_payments_voided_by_app_users_id_fk FOREIGN KEY (voided_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.deferred_sales
    ADD CONSTRAINT deferred_sales_brand_id_brands_id_fk FOREIGN KEY (brand_id) REFERENCES public.brands(id);
--> statement-breakpoint
ALTER TABLE ONLY public.deferred_sales
    ADD CONSTRAINT deferred_sales_buyer_id_buyers_id_fk FOREIGN KEY (buyer_id) REFERENCES public.buyers(id);
--> statement-breakpoint
ALTER TABLE ONLY public.deferred_sales
    ADD CONSTRAINT deferred_sales_buyer_same_shop_fk FOREIGN KEY (shop_id, buyer_id) REFERENCES public.buyers(shop_id, id);
--> statement-breakpoint
ALTER TABLE ONLY public.deferred_sales
    ADD CONSTRAINT deferred_sales_created_by_app_users_id_fk FOREIGN KEY (created_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.deferred_sales
    ADD CONSTRAINT deferred_sales_product_id_products_id_fk FOREIGN KEY (product_id) REFERENCES public.products(id);
--> statement-breakpoint
ALTER TABLE ONLY public.deferred_sales
    ADD CONSTRAINT deferred_sales_shop_id_shops_id_fk FOREIGN KEY (shop_id) REFERENCES public.shops(id);
--> statement-breakpoint
ALTER TABLE ONLY public.deferred_sales
    ADD CONSTRAINT deferred_sales_size_id_product_sizes_id_fk FOREIGN KEY (size_id) REFERENCES public.product_sizes(id);
--> statement-breakpoint
ALTER TABLE ONLY public.deferred_sales
    ADD CONSTRAINT deferred_sales_updated_by_app_users_id_fk FOREIGN KEY (updated_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.deferred_sales
    ADD CONSTRAINT deferred_sales_variety_id_varieties_id_fk FOREIGN KEY (variety_id) REFERENCES public.varieties(id);
--> statement-breakpoint
ALTER TABLE ONLY public.deferred_sales
    ADD CONSTRAINT deferred_sales_voided_by_app_users_id_fk FOREIGN KEY (voided_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.expense_categories
    ADD CONSTRAINT expense_categories_merged_into_expense_categories_id_fk FOREIGN KEY (merged_into) REFERENCES public.expense_categories(id);
--> statement-breakpoint
ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_cash_loan_id_cash_loans_id_fk FOREIGN KEY (cash_loan_id) REFERENCES public.cash_loans(id);
--> statement-breakpoint
ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_category_id_expense_categories_id_fk FOREIGN KEY (category_id) REFERENCES public.expense_categories(id);
--> statement-breakpoint
ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_created_by_app_users_id_fk FOREIGN KEY (created_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_payee_id_payees_id_fk FOREIGN KEY (payee_id) REFERENCES public.payees(id);
--> statement-breakpoint
ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_shop_id_shops_id_fk FOREIGN KEY (shop_id) REFERENCES public.shops(id);
--> statement-breakpoint
ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_staff_id_staff_id_fk FOREIGN KEY (staff_id) REFERENCES public.staff(id);
--> statement-breakpoint
ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_updated_by_app_users_id_fk FOREIGN KEY (updated_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_voided_by_app_users_id_fk FOREIGN KEY (voided_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.loan_repayments
    ADD CONSTRAINT loan_repayments_cash_loan_id_cash_loans_id_fk FOREIGN KEY (cash_loan_id) REFERENCES public.cash_loans(id);
--> statement-breakpoint
ALTER TABLE ONLY public.loan_repayments
    ADD CONSTRAINT loan_repayments_created_by_app_users_id_fk FOREIGN KEY (created_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.loan_repayments
    ADD CONSTRAINT loan_repayments_shop_id_shops_id_fk FOREIGN KEY (shop_id) REFERENCES public.shops(id);
--> statement-breakpoint
ALTER TABLE ONLY public.loan_repayments
    ADD CONSTRAINT loan_repayments_updated_by_app_users_id_fk FOREIGN KEY (updated_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.loan_repayments
    ADD CONSTRAINT loan_repayments_voided_by_app_users_id_fk FOREIGN KEY (voided_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pack_receipts
    ADD CONSTRAINT pack_receipts_brand_id_brands_id_fk FOREIGN KEY (brand_id) REFERENCES public.brands(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pack_receipts
    ADD CONSTRAINT pack_receipts_created_by_app_users_id_fk FOREIGN KEY (created_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pack_receipts
    ADD CONSTRAINT pack_receipts_product_id_products_id_fk FOREIGN KEY (product_id) REFERENCES public.products(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pack_receipts
    ADD CONSTRAINT pack_receipts_shop_id_shops_id_fk FOREIGN KEY (shop_id) REFERENCES public.shops(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pack_receipts
    ADD CONSTRAINT pack_receipts_size_id_product_sizes_id_fk FOREIGN KEY (size_id) REFERENCES public.product_sizes(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pack_receipts
    ADD CONSTRAINT pack_receipts_updated_by_app_users_id_fk FOREIGN KEY (updated_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pack_receipts
    ADD CONSTRAINT pack_receipts_variety_id_varieties_id_fk FOREIGN KEY (variety_id) REFERENCES public.varieties(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pack_receipts
    ADD CONSTRAINT pack_receipts_voided_by_app_users_id_fk FOREIGN KEY (voided_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.payee_categories
    ADD CONSTRAINT payee_categories_category_id_expense_categories_id_fk FOREIGN KEY (category_id) REFERENCES public.expense_categories(id);
--> statement-breakpoint
ALTER TABLE ONLY public.payee_categories
    ADD CONSTRAINT payee_categories_payee_id_payees_id_fk FOREIGN KEY (payee_id) REFERENCES public.payees(id);
--> statement-breakpoint
ALTER TABLE ONLY public.payees
    ADD CONSTRAINT payees_merged_into_payees_id_fk FOREIGN KEY (merged_into) REFERENCES public.payees(id);
--> statement-breakpoint
ALTER TABLE ONLY public.product_sizes
    ADD CONSTRAINT product_sizes_created_by_app_users_id_fk FOREIGN KEY (created_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.product_sizes
    ADD CONSTRAINT product_sizes_product_type_id_product_types_id_fk FOREIGN KEY (product_type_id) REFERENCES public.product_types(id);
--> statement-breakpoint
ALTER TABLE ONLY public.product_sizes
    ADD CONSTRAINT product_sizes_updated_by_app_users_id_fk FOREIGN KEY (updated_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.product_types
    ADD CONSTRAINT product_types_created_by_app_users_id_fk FOREIGN KEY (created_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.product_types
    ADD CONSTRAINT product_types_updated_by_app_users_id_fk FOREIGN KEY (updated_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_brand_id_brands_id_fk FOREIGN KEY (brand_id) REFERENCES public.brands(id);
--> statement-breakpoint
ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_created_by_app_users_id_fk FOREIGN KEY (created_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_product_type_id_product_types_id_fk FOREIGN KEY (product_type_id) REFERENCES public.product_types(id);
--> statement-breakpoint
ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_updated_by_app_users_id_fk FOREIGN KEY (updated_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_variety_id_varieties_id_fk FOREIGN KEY (variety_id) REFERENCES public.varieties(id);
--> statement-breakpoint
ALTER TABLE ONLY public.revenue_lines
    ADD CONSTRAINT revenue_lines_shop_id_shops_id_fk FOREIGN KEY (shop_id) REFERENCES public.shops(id);
--> statement-breakpoint
ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_shop_id_shops_id_fk FOREIGN KEY (shop_id) REFERENCES public.shops(id);
--> statement-breakpoint
ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_user_id_app_users_id_fk FOREIGN KEY (user_id) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.shops
    ADD CONSTRAINT shops_retired_by_app_users_id_fk FOREIGN KEY (retired_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.staff
    ADD CONSTRAINT staff_merged_into_staff_id_fk FOREIGN KEY (merged_into) REFERENCES public.staff(id);
--> statement-breakpoint
ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_created_by_app_users_id_fk FOREIGN KEY (created_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_product_id_products_id_fk FOREIGN KEY (product_id) REFERENCES public.products(id);
--> statement-breakpoint
ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_shop_id_shops_id_fk FOREIGN KEY (shop_id) REFERENCES public.shops(id);
--> statement-breakpoint
ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_updated_by_app_users_id_fk FOREIGN KEY (updated_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_voided_by_app_users_id_fk FOREIGN KEY (voided_by) REFERENCES public.app_users(id);
--> statement-breakpoint
ALTER TABLE ONLY public.varieties
    ADD CONSTRAINT varieties_merged_into_varieties_id_fk FOREIGN KEY (merged_into) REFERENCES public.varieties(id);
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO statcat_app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.actor_is_owner() FROM PUBLIC;
GRANT ALL ON FUNCTION public.actor_is_owner() TO statcat_app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.actor_may_manage_shops() FROM PUBLIC;
GRANT ALL ON FUNCTION public.actor_may_manage_shops() TO statcat_app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.actor_may_suspend() FROM PUBLIC;
GRANT ALL ON FUNCTION public.actor_may_suspend() TO statcat_app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_create_user(p_email text, p_role public.app_role, p_display_name text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_create_user(p_email text, p_role public.app_role, p_display_name text) TO statcat_app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_set_user_role(p_user_id uuid, p_role public.app_role) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_user_role(p_user_id uuid, p_role public.app_role) TO statcat_app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_set_user_status(p_user_id uuid, p_status public.app_user_status) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_user_status(p_user_id uuid, p_status public.app_user_status) TO statcat_app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.setup_check_code(p_code_hash text, p_ip text, p_user_agent text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.setup_check_code(p_code_hash text, p_ip text, p_user_agent text) TO statcat_app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.setup_create_owner(p_code_hash text, p_email text, p_display_name text, p_password_hash text, p_ip text, p_user_agent text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.setup_create_owner(p_code_hash text, p_email text, p_display_name text, p_password_hash text, p_ip text, p_user_agent text) TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT ON TABLE public.activity_log TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.activity_log_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT ON TABLE public.app_users TO statcat_app;
--> statement-breakpoint
GRANT UPDATE(password_hash) ON TABLE public.app_users TO statcat_app;
--> statement-breakpoint
GRANT UPDATE(password_updated_at) ON TABLE public.app_users TO statcat_app;
--> statement-breakpoint
GRANT UPDATE(must_change_password) ON TABLE public.app_users TO statcat_app;
--> statement-breakpoint
GRANT UPDATE(failed_login_count) ON TABLE public.app_users TO statcat_app;
--> statement-breakpoint
GRANT UPDATE(locked_until) ON TABLE public.app_users TO statcat_app;
--> statement-breakpoint
GRANT UPDATE(last_login_at) ON TABLE public.app_users TO statcat_app;
--> statement-breakpoint
GRANT UPDATE(setup_token_hash) ON TABLE public.app_users TO statcat_app;
--> statement-breakpoint
GRANT UPDATE(setup_token_expires_at) ON TABLE public.app_users TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT ON TABLE public.auth_events TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.auth_events_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT ON TABLE public.backup_runs TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.backup_runs_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.brands TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.brands_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.bulk_sales TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.bulk_sales_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT ON TABLE public.business_logos TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.business_logos_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.business_settings TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.buyers TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.buyers_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.cash_loans TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.cash_loans_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.closed_periods TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.closed_periods_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.counter_revenue_lines TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.counter_revenue_lines_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.daily_revenue TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.daily_revenue_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.deferred_payments TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.deferred_payments_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.deferred_sales TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.deferred_sales_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.expense_categories TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.expense_categories_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.expenses TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.expenses_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.loan_repayments TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.loan_interest_received TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.loan_repayments_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.pack_receipts TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.pack_receipts_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.payee_categories TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.payee_categories_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.payees TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.payees_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.product_sizes TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.product_sizes_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.products TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.product_stock TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.product_types TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.product_types_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.products_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT ON TABLE public.revenue_audit TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.revenue_audit_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.revenue_lines TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.revenue_lines_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.sessions TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.sessions_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.shops TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.shops_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.staff TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.staff_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.stock_movements TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.stock_movements_id_seq TO statcat_app;
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON TABLE public.varieties TO statcat_app;
--> statement-breakpoint
GRANT SELECT,USAGE ON SEQUENCE public.varieties_id_seq TO statcat_app;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES FOR ROLE statcat_owner IN SCHEMA public GRANT SELECT,USAGE ON SEQUENCES TO statcat_app;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES FOR ROLE statcat_owner IN SCHEMA public GRANT SELECT,INSERT,UPDATE ON TABLES TO statcat_app;
--> statement-breakpoint
-- The one shipped row: the system "Bad debt" category a loan write-off files
-- its loss under. Inactive, so nobody files an ordinary expense under it, and
-- found by its system key, so the owner may rename it (SC030 keeps the key).
INSERT INTO public.expense_categories (name, normalized_key, sort_order, is_active, system_key)
VALUES ('Bad debt', 'bad debt', 900, false, 'bad_debt');

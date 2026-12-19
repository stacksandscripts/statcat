-- Fixes from the review of the Dec 6-12 features (the owner, 2026-12-18).
--
--   SC081  While a return of a sale line stands, what the line sold (its
--          product, variant, size or weight) and its price (unit price, price
--          per unit, discount, tax) stay as they are: a refund was worked out
--          from them, and goods went back on that product's shelf. How many
--          were sold may still change; the refunds still add up to the line.
--   SC082  A bill's payment stays under the bill's category and supplier,
--          and never names staff. It moves only to follow a merge.
--   SC083  A credit sale's payments do not drop below what was paid back on
--          it in cash: void the refund first.
--   SC084  A skipped period of a repeating bill is only ever voided, once,
--          by an administrator or the owner, with a reason. The period is
--          then listed as due again.
--
--   cash_back_cents, cash_back_tax_cents
--          A return off a buyer's account that is more than they still owe
--          gives the rest back in cash, up to what they paid, so one item
--          paid in part can come back. These are that cash part; the rest
--          comes off what is owed. A cash return keeps them at nothing.
--   count_stocktake_line
--          What the books expected is the stock at the end of the day
--          counted, not today's, so a count entered late does not undo what
--          happened after it.
--   enforce_scheduled_bill
--          A paused schedule takes no bill for a period on or after the day
--          it was paused, as the page already showed.
--   deferred_payment_revenue
--          Each payment's tax is its share as it stood on the day it was paid,
--          so a later return no longer moves the tax of earlier days, which
--          may be in a closed period. Paid in full, the tax still adds up to
--          what was owed.

DROP INDEX "bill_schedule_skips_period_uq";--> statement-breakpoint
ALTER TABLE "bill_schedule_skips" ADD COLUMN "voided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bill_schedule_skips" ADD COLUMN "voided_by" uuid;--> statement-breakpoint
ALTER TABLE "bill_schedule_skips" ADD COLUMN "void_reason" text;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD COLUMN "cash_back_cents" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD COLUMN "cash_back_tax_cents" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "bill_schedule_skips" ADD CONSTRAINT "bill_schedule_skips_voided_by_app_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bill_schedule_skips_period_uq" ON "bill_schedule_skips" USING btree ("schedule_id","period_date") WHERE "bill_schedule_skips"."voided_at" is null;--> statement-breakpoint
ALTER TABLE "bill_schedule_skips" ADD CONSTRAINT "bill_schedule_skips_void" CHECK (("bill_schedule_skips"."voided_at" is null) = ("bill_schedule_skips"."void_reason" is null) and ("bill_schedule_skips"."void_reason" is null or ("bill_schedule_skips"."void_reason" = btrim("bill_schedule_skips"."void_reason") and char_length("bill_schedule_skips"."void_reason") between 1 and 500)));--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_cash_back" CHECK ("sale_returns"."cash_back_cents" between 0 and "sale_returns"."refund_cents" and "sale_returns"."cash_back_tax_cents" between 0 and "sale_returns"."refund_tax_cents" and ("sale_returns"."refund_method" = 'account' or ("sale_returns"."cash_back_cents" = 0 and "sale_returns"."cash_back_tax_cents" = 0)));
--> statement-breakpoint
-- What was paid back in cash on a credit sale: every cash return, and the
-- cash part of returns off the account.
CREATE FUNCTION public.sale_cash_back(p_sale bigint) RETURNS bigint
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT coalesce(sum(CASE WHEN refund_method = 'cash' THEN refund_cents + refund_tax_cents
                           ELSE cash_back_cents + cash_back_tax_cents END), 0)::bigint
    FROM sale_returns
   WHERE deferred_sale_id = p_sale AND voided_at IS NULL;
$$;
--> statement-breakpoint
-- What returns took off a buyer's account: the refund less any cash part.
CREATE OR REPLACE FUNCTION public.credit_returned(p_sale bigint, OUT cents bigint, OUT tax_cents bigint)
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT coalesce(sum(refund_cents - cash_back_cents), 0)::bigint,
         coalesce(sum(refund_tax_cents - cash_back_tax_cents), 0)::bigint
    FROM sale_returns
   WHERE deferred_sale_id = p_sale AND refund_method = 'account' AND voided_at IS NULL;
$$;
--> statement-breakpoint
-- As migration 0029, with the cash part of a return off the account.
CREATE OR REPLACE FUNCTION public.enforce_sale_return() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  line_shop bigint;
  line_date date;
  line_quantity integer;
  line_total bigint;
  line_tax bigint;
  line_voided timestamptz;
  line_written timestamptz;
  line_charge text;
  before_quantity integer;
  before_cents bigint;
  before_tax bigint;
  paid bigint := 0;
  owed bigint;
  cash_back bigint;
  over bigint;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Fixed once written: only voided, once.
    IF OLD.voided_at IS NOT NULL
       OR (to_jsonb(NEW) - ARRAY['voided_at', 'voided_by', 'void_reason', 'version',
                                 'updated_at', 'updated_by'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['voided_at', 'voided_by', 'void_reason', 'version',
                                 'updated_at', 'updated_by']) THEN
      RAISE EXCEPTION 'Return % is fixed; void it and record it again.', NEW.id
        USING ERRCODE = 'SC066';
    END IF;
    RETURN NEW;
  END IF;

  -- Worked out here, whatever was sent.
  NEW.cash_back_cents := 0;
  NEW.cash_back_tax_cents := 0;

  IF NEW.bulk_sale_id IS NOT NULL THEN
    SELECT shop_id, business_date, quantity, line_total_cents, tax_cents, voided_at,
           NULL::timestamptz, charge_label
      INTO line_shop, line_date, line_quantity, line_total, line_tax, line_voided,
           line_written, line_charge
      FROM bulk_sales WHERE id = NEW.bulk_sale_id FOR UPDATE;
  ELSE
    SELECT shop_id, business_date, quantity, total_cents, tax_cents, voided_at,
           written_off_at, charge_label
      INTO line_shop, line_date, line_quantity, line_total, line_tax, line_voided,
           line_written, line_charge
      FROM deferred_sales WHERE id = NEW.deferred_sale_id FOR UPDATE;
    SELECT coalesce(sum(amount_cents), 0) INTO paid
      FROM deferred_payments WHERE deferred_sale_id = NEW.deferred_sale_id AND voided_at IS NULL;
  END IF;

  IF line_shop IS NULL THEN
    RAISE EXCEPTION 'Sale line for return does not exist.' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF line_written IS NOT NULL THEN
    RAISE EXCEPTION 'Credit sale % has been written off; it takes no return.', NEW.deferred_sale_id
      USING ERRCODE = 'SC037';
  END IF;
  IF line_voided IS NOT NULL OR NEW.shop_id <> line_shop OR NEW.business_date < line_date THEN
    RAISE EXCEPTION 'A return is of a sale that stands, in its shop, on or after its date.'
      USING ERRCODE = 'SC064';
  END IF;
  IF NEW.restock AND line_charge IS NOT NULL THEN
    RAISE EXCEPTION 'A charge is not stock, so nothing goes back on the shelf.'
      USING ERRCODE = 'SC064';
  END IF;

  SELECT coalesce(sum(quantity), 0), coalesce(sum(refund_cents), 0),
         coalesce(sum(refund_tax_cents), 0)
    INTO before_quantity, before_cents, before_tax
    FROM sale_returns
   WHERE voided_at IS NULL
     AND (bulk_sale_id = NEW.bulk_sale_id OR deferred_sale_id = NEW.deferred_sale_id);
  IF before_quantity + NEW.quantity > line_quantity THEN
    RAISE EXCEPTION 'Only % of % sold can still come back.', line_quantity - before_quantity,
      line_quantity
      USING ERRCODE = 'SC063';
  END IF;

  -- The share of the line returned so far, rounded half up, less what
  -- earlier returns refunded: every return of the whole line adds up to it.
  NEW.refund_cents := round(line_total::numeric * (before_quantity + NEW.quantity) / line_quantity)
                      - before_cents;
  NEW.refund_tax_cents := round(line_tax::numeric * (before_quantity + NEW.quantity) / line_quantity)
                          - before_tax;

  IF NEW.deferred_sale_id IS NOT NULL THEN
    cash_back := sale_cash_back(NEW.deferred_sale_id);
    IF NEW.refund_method = 'account' THEN
      owed := line_total + line_tax - paid
              - (credit_returned(NEW.deferred_sale_id)).cents
              - (credit_returned(NEW.deferred_sale_id)).tax_cents;
      -- More than is still owed: the rest was paid, so it goes back in cash.
      over := NEW.refund_cents + NEW.refund_tax_cents - greatest(owed, 0);
      IF over > 0 THEN
        IF over > paid - cash_back THEN
          RAISE EXCEPTION 'Only % is still owed and % paid on credit sale % that has not been given back.',
            greatest(owed, 0), paid - cash_back, NEW.deferred_sale_id
            USING ERRCODE = 'SC065';
        END IF;
        -- The cash part's tax is its share of the refund's, rounded half up.
        NEW.cash_back_tax_cents := round(over::numeric * NEW.refund_tax_cents
                                         / (NEW.refund_cents + NEW.refund_tax_cents));
        NEW.cash_back_cents := over - NEW.cash_back_tax_cents;
      END IF;
    ELSIF NEW.refund_cents + NEW.refund_tax_cents > paid - cash_back THEN
      RAISE EXCEPTION 'Only % was paid on credit sale % that has not been given back.',
        paid - cash_back, NEW.deferred_sale_id
        USING ERRCODE = 'SC065';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- As migration 0029, and while a return stands the line keeps what it sold
-- and its price (SC081).
CREATE OR REPLACE FUNCTION public.enforce_line_returns() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  returned integer;
BEGIN
  SELECT coalesce(sum(quantity), 0) INTO returned
    FROM sale_returns
   WHERE voided_at IS NULL
     AND CASE WHEN TG_TABLE_NAME = 'bulk_sales' THEN bulk_sale_id ELSE deferred_sale_id END
         = NEW.id;
  IF returned = 0 THEN
    RETURN NEW;
  END IF;
  IF NEW.voided_at IS NOT NULL OR NEW.quantity < returned THEN
    RAISE EXCEPTION 'Sale % has % returned; void the returns first.', NEW.id, returned
      USING ERRCODE = 'SC063';
  END IF;
  -- A percent discount is worked out after this trigger, so only the percent
  -- is compared when there is one.
  IF NEW.product_id IS DISTINCT FROM OLD.product_id
     OR NEW.variant_id IS DISTINCT FROM OLD.variant_id
     OR NEW.size_id IS DISTINCT FROM OLD.size_id
     OR NEW.size_amount IS DISTINCT FROM OLD.size_amount
     OR NEW.unit_price_cents IS DISTINCT FROM OLD.unit_price_cents
     OR NEW.price_per_unit_cents IS DISTINCT FROM OLD.price_per_unit_cents
     OR NEW.tax_percent IS DISTINCT FROM OLD.tax_percent
     OR NEW.discount_percent IS DISTINCT FROM OLD.discount_percent
     OR (NEW.discount_percent IS NULL AND NEW.discount_cents IS DISTINCT FROM OLD.discount_cents) THEN
    RAISE EXCEPTION 'Sale % has % returned, so what it sold and its price are fixed; void the returns first.',
      NEW.id, returned
      USING ERRCODE = 'SC081';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- As migration 0029, and a payment does not drop below what was paid back
-- in cash (SC083).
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
  cash_back bigint;
BEGIN
  SELECT total_cents + tax_cents, voided_at, written_off_at, shop_id
    INTO sale_total, sale_voided, sale_written, sale_shop
  FROM deferred_sales WHERE id = NEW.deferred_sale_id
  FOR UPDATE;
  -- Less what returns took off the buyer's account (migration 0029).
  sale_total := sale_total - (credit_returned(NEW.deferred_sale_id)).cents
                - (credit_returned(NEW.deferred_sale_id)).tax_cents;

  IF sale_total IS NULL THEN
    RAISE EXCEPTION 'Deferred sale % does not exist.', NEW.deferred_sale_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF sale_written IS NOT NULL THEN
    RAISE EXCEPTION 'Deferred sale % has been written off; its payments are fixed.',
      NEW.deferred_sale_id
      USING ERRCODE = 'SC037';
  END IF;

  SELECT coalesce(sum(amount_cents), 0) INTO already_paid
  FROM deferred_payments
  WHERE deferred_sale_id = NEW.deferred_sale_id
    AND voided_at IS NULL
    AND id <> NEW.id;

  -- Money paid back in cash was money paid: what is paid stays at least that.
  IF TG_OP = 'UPDATE' AND OLD.voided_at IS NULL
     AND (NEW.voided_at IS NOT NULL OR NEW.amount_cents < OLD.amount_cents) THEN
    cash_back := sale_cash_back(NEW.deferred_sale_id);
    IF already_paid + (CASE WHEN NEW.voided_at IS NULL THEN NEW.amount_cents ELSE 0 END)
       < cash_back THEN
      RAISE EXCEPTION 'Credit sale % has % paid back in cash; void that refund first.',
        NEW.deferred_sale_id, cash_back
        USING ERRCODE = 'SC083';
    END IF;
  END IF;

  -- Voiding a payment otherwise only ever reduces what was paid.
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
-- As migration 0029, with the cash part of returns off the account.
CREATE OR REPLACE VIEW public.cash_refunds AS
 SELECT r.id AS return_id,
    r.shop_id,
    r.business_date,
    CASE WHEN r.bulk_sale_id IS NOT NULL THEN 'bulk'::text ELSE 'deferred'::text END AS sale_kind,
    r.bulk_sale_id,
    r.deferred_sale_id,
    coalesce(b.invoice_id, d.invoice_id) AS invoice_id,
    CASE WHEN r.refund_method = 'cash' THEN r.refund_cents ELSE r.cash_back_cents END
      AS amount_cents,
    CASE WHEN r.refund_method = 'cash' THEN r.refund_tax_cents ELSE r.cash_back_tax_cents END
      AS tax_cents
   FROM public.sale_returns r
     LEFT JOIN public.bulk_sales b ON b.id = r.bulk_sale_id
     LEFT JOIN public.deferred_sales d ON d.id = r.deferred_sale_id
  WHERE r.voided_at IS NULL
    AND (r.refund_method = 'cash' OR r.cash_back_cents + r.cash_back_tax_cents > 0);
--> statement-breakpoint
-- Each payment's tax is what the tax paid to date comes to on its day, less
-- the same for the payment before, each worked out with what returns had
-- taken off the account by its own day. A later return then moves no earlier
-- payment, and paid in full the tax adds up to what was owed. With no
-- returns this is migration 0016's split exactly.
CREATE OR REPLACE VIEW public.deferred_payment_revenue AS
 SELECT shop_id,
    business_date,
    deferred_sale_id,
    payment_id,
    (amount_cents - tax_cents)::bigint AS amount_cents,
    tax_cents
   FROM ( SELECT c.shop_id,
            c.business_date,
            c.deferred_sale_id,
            c.payment_id,
            c.amount_cents,
            (c.tax_to_date - coalesce(lag(c.tax_to_date) OVER (PARTITION BY c.deferred_sale_id
                                                                 ORDER BY c.business_date, c.payment_id), 0))::bigint
              AS tax_cents
           FROM ( SELECT p.shop_id,
                    p.business_date,
                    p.deferred_sale_id,
                    p.payment_id,
                    p.amount_cents,
                    coalesce(floor((p.paid_to_date * (s.tax_cents - r.tax_cents))::numeric
                                   / nullif(s.total_cents + s.tax_cents - r.cents - r.tax_cents, 0)), 0)
                      AS tax_to_date
                   FROM ( SELECT x.shop_id,
                            x.business_date,
                            x.deferred_sale_id,
                            x.id AS payment_id,
                            x.amount_cents,
                            sum(x.amount_cents) OVER (PARTITION BY x.deferred_sale_id
                                                      ORDER BY x.business_date, x.id) AS paid_to_date
                           FROM public.deferred_payments x
                          WHERE x.voided_at IS NULL) p
                     JOIN public.deferred_sales s ON s.id = p.deferred_sale_id
                     CROSS JOIN LATERAL ( SELECT coalesce(sum(t.refund_cents - t.cash_back_cents), 0) AS cents,
                            coalesce(sum(t.refund_tax_cents - t.cash_back_tax_cents), 0) AS tax_cents
                           FROM public.sale_returns t
                          WHERE t.deferred_sale_id = s.id AND t.refund_method = 'account'
                            AND t.voided_at IS NULL AND t.business_date <= p.business_date) r) c) split;
--> statement-breakpoint
-- As migration 0032, and a payment keeps its bill's category and supplier
-- (SC082), moving only to follow a merge.
CREATE OR REPLACE FUNCTION public.enforce_bill_payment() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  bill record;
  paid bigint;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.bill_id IS DISTINCT FROM OLD.bill_id THEN
      RAISE EXCEPTION 'Expense % stays with the bill it paid.', NEW.id USING ERRCODE = 'SC071';
    END IF;
    IF NEW.bill_id IS NOT NULL
       AND (NEW.staff_id IS NOT NULL
            OR (NEW.category_id IS DISTINCT FROM OLD.category_id
                AND NOT EXISTS (SELECT 1 FROM expense_categories
                                 WHERE id = OLD.category_id AND merged_into = NEW.category_id))
            OR (NEW.payee_id IS DISTINCT FROM OLD.payee_id
                AND NOT EXISTS (SELECT 1 FROM payees
                                 WHERE id = OLD.payee_id AND merged_into = NEW.payee_id))) THEN
      RAISE EXCEPTION 'Expense % pays a bill, so it stays under the bill''s category and supplier.',
        NEW.id USING ERRCODE = 'SC082';
    END IF;
    IF NEW.bill_id IS NULL
       OR (NEW.amount_cents = OLD.amount_cents AND NEW.business_date = OLD.business_date
           AND NEW.shop_id = OLD.shop_id
           AND (NEW.voided_at IS NOT NULL OR OLD.voided_at IS NULL)) THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.bill_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Payments of one bill wait for each other here, so two cannot both fit.
  SELECT * INTO bill FROM supplier_bills WHERE id = NEW.bill_id FOR NO KEY UPDATE;
  IF bill.voided_at IS NOT NULL OR bill.shop_id <> NEW.shop_id
     OR NEW.business_date < bill.business_date THEN
    RAISE EXCEPTION 'A payment is of a bill that stands, in its shop, on or after its date.'
      USING ERRCODE = 'SC071';
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.category_id := bill.category_id;
    NEW.payee_id := bill.payee_id;
  END IF;

  IF NEW.voided_at IS NULL THEN
    paid := bill_paid(bill.id)
            - CASE WHEN TG_OP = 'UPDATE' AND OLD.voided_at IS NULL THEN OLD.amount_cents ELSE 0 END;
    IF paid + NEW.amount_cents > bill.amount_cents THEN
      RAISE EXCEPTION 'Bill % has % left to pay.', bill.id, bill.amount_cents - paid
        USING ERRCODE = 'SC071';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- As migration 0030, with what the books held at the end of the day counted.
CREATE OR REPLACE FUNCTION public.count_stocktake_line() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  head record;
BEGIN
  SELECT shop_id, business_date, notes, created_by INTO head
    FROM stocktakes WHERE id = NEW.stocktake_id;
  PERFORM 1 FROM products WHERE id = NEW.product_id FOR NO KEY UPDATE;
  IF NEW.variant_id IS NOT NULL THEN
    PERFORM 1 FROM product_variants WHERE id = NEW.variant_id FOR NO KEY UPDATE;
  END IF;
  NEW.expected_amount := coalesce((
    SELECT sum(amount) FROM dated_stock_effects
     WHERE shop_id = head.shop_id AND product_id = NEW.product_id
       AND (NEW.variant_id IS NULL OR variant_id = NEW.variant_id)
       AND business_date <= head.business_date), 0);
  NEW.movement_id := NULL;
  IF NEW.counted_amount <> NEW.expected_amount THEN
    INSERT INTO stock_movements
      (shop_id, business_date, product_id, variant_id, kind, amount, reason, stocktake_id,
       notes, created_by, updated_by)
    VALUES (head.shop_id, head.business_date, NEW.product_id, NEW.variant_id, 'adjustment',
            NEW.counted_amount - NEW.expected_amount, 'count', NEW.stocktake_id,
            coalesce(nullif(btrim(head.notes), ''), 'Stocktake'),
            head.created_by, head.created_by)
    RETURNING id INTO NEW.movement_id;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- As migration 0033, a voided skip takes nothing away, and a paused schedule
-- takes no bill from the day it was paused.
CREATE OR REPLACE FUNCTION public.enforce_scheduled_bill() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  s record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.schedule_id IS DISTINCT FROM OLD.schedule_id
       OR NEW.period_date IS DISTINCT FROM OLD.period_date THEN
      RAISE EXCEPTION 'Bill % keeps the repeating bill and period it was added for.', NEW.id
        USING ERRCODE = 'SC073';
    END IF;
    IF NEW.schedule_id IS NULL OR (NEW.shop_id = OLD.shop_id AND NEW.payee_id = OLD.payee_id
                                   AND NEW.category_id = OLD.category_id) THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.schedule_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Adding a period and skipping it wait for each other here, so both cannot pass.
  SELECT shop_id, payee_id, category_id, paused_on INTO s
    FROM bill_schedules WHERE id = NEW.schedule_id FOR NO KEY UPDATE;
  IF TG_OP = 'INSERT' AND (s.shop_id <> NEW.shop_id OR s.payee_id <> NEW.payee_id
                           OR s.category_id <> NEW.category_id) THEN
    RAISE EXCEPTION 'A bill for repeating bill % is in its shop, from its payee, under its category.',
      NEW.schedule_id USING ERRCODE = 'SC073';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.shop_id <> OLD.shop_id THEN
    RAISE EXCEPTION 'Bill % stays in the shop of its repeating bill.', NEW.id
      USING ERRCODE = 'SC073';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT bill_schedule_has_period(NEW.schedule_id, NEW.period_date) THEN
      RAISE EXCEPTION '% is not a period of repeating bill %.', NEW.period_date, NEW.schedule_id
        USING ERRCODE = 'SC073';
    END IF;
    IF s.paused_on IS NOT NULL AND NEW.period_date >= s.paused_on THEN
      RAISE EXCEPTION 'Repeating bill % is paused from %, so it takes no bill for %.',
        NEW.schedule_id, s.paused_on, NEW.period_date
        USING ERRCODE = 'SC073';
    END IF;
    IF EXISTS (SELECT 1 FROM bill_schedule_skips
                WHERE schedule_id = NEW.schedule_id AND period_date = NEW.period_date
                  AND voided_at IS NULL) THEN
      RAISE EXCEPTION 'The period of % was skipped, so it takes no bill.', NEW.period_date
        USING ERRCODE = 'SC073';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- As migration 0033, and a skip is voided, never changed (SC084).
CREATE OR REPLACE FUNCTION public.enforce_bill_schedule_skip() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  shop bigint;
BEGIN
  SELECT shop_id INTO shop FROM bill_schedules WHERE id = NEW.schedule_id FOR NO KEY UPDATE;
  IF NOT actor_may_work_in(shop) THEN
    RAISE EXCEPTION 'You do not work at shop %, so nothing was saved there (%).', shop, TG_TABLE_NAME
      USING ERRCODE = 'SC050';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL
       OR (to_jsonb(NEW) - ARRAY['voided_at', 'voided_by', 'void_reason'])
          IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['voided_at', 'voided_by', 'void_reason']) THEN
      RAISE EXCEPTION 'Skip % is fixed: it is only voided, once.', NEW.id USING ERRCODE = 'SC084';
    END IF;
    IF current_user = 'statcat_app' AND current_actor_role() NOT IN ('owner', 'admin') THEN
      RAISE EXCEPTION 'Only an administrator or the owner takes back a skipped period.'
        USING ERRCODE = 'SC084';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'A skip is written standing, and voided later.' USING ERRCODE = 'SC084';
  END IF;
  IF NOT bill_schedule_has_period(NEW.schedule_id, NEW.period_date) THEN
    RAISE EXCEPTION '% is not a period of repeating bill %.', NEW.period_date, NEW.schedule_id
      USING ERRCODE = 'SC073';
  END IF;
  IF EXISTS (SELECT 1 FROM supplier_bills
              WHERE schedule_id = NEW.schedule_id AND period_date = NEW.period_date
                AND voided_at IS NULL) THEN
    RAISE EXCEPTION 'The period of % has a bill, so it is not skipped. Void the bill first.',
      NEW.period_date USING ERRCODE = 'SC073';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
GRANT UPDATE ON TABLE public.bill_schedule_skips TO statcat_app;

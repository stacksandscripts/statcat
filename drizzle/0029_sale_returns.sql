-- Returns and refunds (the owner, 2026-12-06).
--
--   sale_returns     goods brought back: some or all of one product sale or
--                    credit sale line, on the day they came back, with a
--                    reason. The refund is the line's share after its
--                    discount, and its share of the tax, worked out here and
--                    fixed: the items returned so far, as a share of the
--                    line, rounded half up, less what earlier returns
--                    refunded, so returning everything refunds exactly the
--                    line. A return is voided, never changed (SC066).
--   refund_method    'cash': paid back, taken off that day's revenue and its
--                    tax off the tax collected. 'account': taken off what a
--                    credit buyer owes, never below what they have paid
--                    (SC065). Cash back on a credit sale is at most what was
--                    paid on it, less earlier cash refunds.
--   restock          the goods go back on the shelf: a 'return' stock
--                    movement is written with the return and voided with it,
--                    never on its own (SC066). Voiding a return whose goods
--                    were sold again is refused by the stock check (SC019).
--
--   SC063  More returned than the line sold, counting earlier returns; or a
--          line corrected below, or voided with, what has come back.
--   SC064  A return is of a live line, in its shop, on or after its date.
--   SC065  A refund more than can be given back: on account, more than is
--          still owed; in cash on a credit sale, more than was paid.
--   SC066  A return, and the stock it put back, are fixed: only voided.
--
-- What a credit buyer owes is now the line's total and tax less returns to
-- their account; credit_returned() gives both parts, and the payment ceiling,
-- the open-balance check and the tax split of payments read it.

CREATE TABLE "sale_returns" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sale_returns_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"shop_id" bigint NOT NULL,
	"business_date" date NOT NULL,
	"bulk_sale_id" bigint,
	"deferred_sale_id" bigint,
	"quantity" integer NOT NULL,
	"refund_cents" bigint NOT NULL,
	"refund_tax_cents" bigint NOT NULL,
	"refund_method" text NOT NULL,
	"restock" boolean NOT NULL,
	"reason" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"idempotency_key" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	CONSTRAINT "sale_returns_one_line" CHECK (num_nonnulls("sale_returns"."bulk_sale_id", "sale_returns"."deferred_sale_id") = 1),
	CONSTRAINT "sale_returns_quantity" CHECK ("sale_returns"."quantity" > 0),
	CONSTRAINT "sale_returns_refund" CHECK ("sale_returns"."refund_cents" >= 0 and "sale_returns"."refund_tax_cents" >= 0),
	CONSTRAINT "sale_returns_method" CHECK ("sale_returns"."refund_method" = 'cash' or ("sale_returns"."refund_method" = 'account' and "sale_returns"."deferred_sale_id" is not null)),
	CONSTRAINT "sale_returns_reason" CHECK ("sale_returns"."reason" = btrim("sale_returns"."reason") and char_length("sale_returns"."reason") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_kind";--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_amount";--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "sale_return_id" bigint;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_bulk_sale_id_bulk_sales_id_fk" FOREIGN KEY ("bulk_sale_id") REFERENCES "public"."bulk_sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_deferred_sale_id_deferred_sales_id_fk" FOREIGN KEY ("deferred_sale_id") REFERENCES "public"."deferred_sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_created_by_app_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_updated_by_app_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_voided_by_app_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sale_returns_bulk_idx" ON "sale_returns" USING btree ("bulk_sale_id");--> statement-breakpoint
CREATE INDEX "sale_returns_deferred_idx" ON "sale_returns" USING btree ("deferred_sale_id");--> statement-breakpoint
CREATE INDEX "sale_returns_date_idx" ON "sale_returns" USING btree ("business_date");--> statement-breakpoint
CREATE UNIQUE INDEX "sale_returns_idempotency_uq" ON "sale_returns" USING btree ("idempotency_key") WHERE "sale_returns"."idempotency_key" is not null;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_sale_return_id_sale_returns_id_fk" FOREIGN KEY ("sale_return_id") REFERENCES "public"."sale_returns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_return" CHECK (("stock_movements"."kind" = 'return') = ("stock_movements"."sale_return_id" is not null));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_kind" CHECK ("stock_movements"."kind" in ('receipt', 'adjustment', 'transfer', 'return'));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_amount" CHECK (("stock_movements"."kind" in ('receipt', 'transfer', 'return') and "stock_movements"."amount" > 0) or ("stock_movements"."kind" = 'adjustment' and "stock_movements"."amount" <> 0));
--> statement-breakpoint
CREATE FUNCTION public.credit_returned(p_sale bigint, OUT cents bigint, OUT tax_cents bigint)
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT coalesce(sum(refund_cents), 0)::bigint, coalesce(sum(refund_tax_cents), 0)::bigint
    FROM sale_returns
   WHERE deferred_sale_id = p_sale AND refund_method = 'account' AND voided_at IS NULL;
$$;
--> statement-breakpoint
CREATE FUNCTION public.enforce_sale_return() RETURNS trigger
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
    IF NEW.refund_method = 'account' THEN
      owed := line_total + line_tax - paid
              - (credit_returned(NEW.deferred_sale_id)).cents
              - (credit_returned(NEW.deferred_sale_id)).tax_cents;
      IF NEW.refund_cents + NEW.refund_tax_cents > owed THEN
        RAISE EXCEPTION 'Only % is still owed on credit sale %; refund the rest in cash.', owed,
          NEW.deferred_sale_id
          USING ERRCODE = 'SC065';
      END IF;
    ELSE
      SELECT coalesce(sum(refund_cents + refund_tax_cents), 0) INTO cash_back
        FROM sale_returns
       WHERE deferred_sale_id = NEW.deferred_sale_id AND refund_method = 'cash'
         AND voided_at IS NULL;
      IF NEW.refund_cents + NEW.refund_tax_cents > paid - cash_back THEN
        RAISE EXCEPTION 'Only % was paid on credit sale % that has not been given back.',
          paid - cash_back, NEW.deferred_sale_id
          USING ERRCODE = 'SC065';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- The goods put back on the shelf, written and voided with their return.
CREATE FUNCTION public.restock_sale_return() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.restock THEN
      INSERT INTO stock_movements
        (shop_id, business_date, product_id, variant_id, kind, amount, sale_return_id, notes,
         created_by, updated_by)
      SELECT NEW.shop_id, NEW.business_date, l.product_id, l.variant_id, 'return',
             l.size_amount * NEW.quantity, NEW.id, NEW.reason, NEW.created_by, NEW.created_by
        FROM (SELECT product_id, variant_id, size_amount FROM bulk_sales
               WHERE id = NEW.bulk_sale_id
              UNION ALL
              SELECT product_id, variant_id, size_amount FROM deferred_sales
               WHERE id = NEW.deferred_sale_id) l;
    END IF;
  ELSIF NEW.voided_at IS NOT NULL AND OLD.voided_at IS NULL THEN
    UPDATE stock_movements
       SET voided_at = NEW.voided_at, voided_by = NEW.voided_by, void_reason = NEW.void_reason,
           updated_by = NEW.updated_by
     WHERE sale_return_id = NEW.id AND voided_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- A 'return' movement belongs to its return (SC066).
CREATE FUNCTION public.enforce_return_movement() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.sale_return_id IS DISTINCT FROM OLD.sale_return_id
     OR NEW.kind IS DISTINCT FROM OLD.kind THEN
    RAISE EXCEPTION 'Stock put back by a return is written with the return.'
      USING ERRCODE = 'SC066';
  END IF;
  RAISE EXCEPTION 'Stock put back by a return changes only when the return is voided.'
    USING ERRCODE = 'SC066';
END;
$$;
--> statement-breakpoint
-- A sale line stays at least as big as what came back, and is not voided
-- while a return of it stands (SC063).
CREATE FUNCTION public.enforce_line_returns() RETURNS trigger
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
  IF returned > 0 AND (NEW.voided_at IS NOT NULL OR NEW.quantity < returned) THEN
    RAISE EXCEPTION 'Sale % has % returned; void the returns first.', NEW.id, returned
      USING ERRCODE = 'SC063';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER sale_returns_rules BEFORE INSERT OR UPDATE ON public.sale_returns FOR EACH ROW EXECUTE FUNCTION public.enforce_sale_return();--> statement-breakpoint
CREATE TRIGGER sale_returns_restock AFTER INSERT OR UPDATE ON public.sale_returns FOR EACH ROW EXECUTE FUNCTION public.restock_sale_return();--> statement-breakpoint
CREATE TRIGGER sale_returns_audit AFTER INSERT OR DELETE OR UPDATE ON public.sale_returns FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER sale_returns_closed_period BEFORE INSERT OR UPDATE ON public.sale_returns FOR EACH ROW EXECUTE FUNCTION public.enforce_closed_period();--> statement-breakpoint
CREATE TRIGGER sale_returns_initial_version BEFORE INSERT ON public.sale_returns FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();--> statement-breakpoint
CREATE TRIGGER sale_returns_no_delete BEFORE DELETE ON public.sale_returns FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
CREATE TRIGGER sale_returns_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.sale_returns FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();--> statement-breakpoint
CREATE TRIGGER sale_returns_version BEFORE UPDATE ON public.sale_returns FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();--> statement-breakpoint
CREATE TRIGGER sale_returns_entry_date BEFORE INSERT OR UPDATE OF business_date ON public.sale_returns FOR EACH ROW EXECUTE FUNCTION public.enforce_entry_date();--> statement-breakpoint
CREATE TRIGGER sale_returns_shop_access BEFORE INSERT OR UPDATE ON public.sale_returns FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER stock_movements_return BEFORE INSERT OR UPDATE ON public.stock_movements FOR EACH ROW WHEN (NEW.kind = 'return' OR NEW.sale_return_id IS NOT NULL) EXECUTE FUNCTION public.enforce_return_movement();--> statement-breakpoint
CREATE TRIGGER bulk_sales_returns BEFORE UPDATE ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_line_returns();--> statement-breakpoint
CREATE TRIGGER deferred_sales_returns BEFORE UPDATE ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_line_returns();--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.sale_returns TO statcat_app;--> statement-breakpoint
GRANT SELECT, USAGE ON SEQUENCE public.sale_returns_id_seq TO statcat_app;--> statement-breakpoint
-- What a credit buyer owes is after returns to their account.
CREATE OR REPLACE FUNCTION public.credit_balance_open() RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM deferred_sales s CROSS JOIN LATERAL credit_returned(s.id) r
     WHERE s.voided_at IS NULL AND s.written_off_at IS NULL
       AND s.total_cents + s.tax_cents - r.cents - r.tax_cents
           > coalesce((SELECT sum(p.amount_cents) FROM deferred_payments p
                        WHERE p.deferred_sale_id = s.id AND p.voided_at IS NULL), 0));
$$;
--> statement-breakpoint
-- As before, less returns to the account.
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
-- As before, less returns to the account.
CREATE OR REPLACE FUNCTION public.enforce_deferred_sale_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  paid bigint;
  owed bigint;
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

  owed := NEW.quantity * NEW.unit_price_cents - NEW.discount_cents
          + round((NEW.quantity::numeric * NEW.unit_price_cents - NEW.discount_cents)
                  * NEW.tax_percent / 100)::bigint;
  -- Less what returns took off the buyer's account (migration 0029).
  owed := owed - (credit_returned(NEW.id)).cents - (credit_returned(NEW.id)).tax_cents;
  -- A repricing that contradicts money already received.
  IF owed < paid THEN
    RAISE EXCEPTION
      'Deferred sale % cannot total % when % has already been paid against it.',
      NEW.id, owed, paid
      USING ERRCODE = 'SC006';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- As before, with the tax still owed after returns to the account.
CREATE OR REPLACE VIEW public.deferred_payment_revenue AS
 SELECT shop_id,
    business_date,
    deferred_sale_id,
    payment_id,
    (amount_cents - tax_cents)::bigint AS amount_cents,
    tax_cents
   FROM ( SELECT p.shop_id,
            p.business_date,
            p.deferred_sale_id,
            p.payment_id,
            p.amount_cents,
            (floor((p.paid_to_date * (s.tax_cents - r.tax_cents))::numeric
                   / (s.total_cents + s.tax_cents - r.cents - r.tax_cents))
             - floor(((p.paid_to_date - p.amount_cents) * (s.tax_cents - r.tax_cents))::numeric
                     / (s.total_cents + s.tax_cents - r.cents - r.tax_cents)))::bigint AS tax_cents
           FROM ( SELECT r.shop_id,
                    r.business_date,
                    r.deferred_sale_id,
                    r.id AS payment_id,
                    r.amount_cents,
                    sum(r.amount_cents) OVER (PARTITION BY r.deferred_sale_id
                                              ORDER BY r.business_date, r.id) AS paid_to_date
                   FROM public.deferred_payments r
                  WHERE r.voided_at IS NULL) p
             JOIN public.deferred_sales s ON s.id = p.deferred_sale_id
             CROSS JOIN LATERAL public.credit_returned(s.id) r) split;
--> statement-breakpoint
-- Money paid back over the counter, by the day it went back: taken off that
-- day's product sales or credit payments, and its tax off the tax collected.
-- Returns to a buyer's account are not money paid back; they lower what is
-- owed instead.
CREATE VIEW public.cash_refunds AS
 SELECT r.id AS return_id,
    r.shop_id,
    r.business_date,
    CASE WHEN r.bulk_sale_id IS NOT NULL THEN 'bulk'::text ELSE 'deferred'::text END AS sale_kind,
    r.bulk_sale_id,
    r.deferred_sale_id,
    coalesce(b.invoice_id, d.invoice_id) AS invoice_id,
    r.refund_cents AS amount_cents,
    r.refund_tax_cents AS tax_cents
   FROM public.sale_returns r
     LEFT JOIN public.bulk_sales b ON b.id = r.bulk_sale_id
     LEFT JOIN public.deferred_sales d ON d.id = r.deferred_sale_id
  WHERE r.voided_at IS NULL AND r.refund_method = 'cash';
--> statement-breakpoint
GRANT SELECT ON TABLE public.cash_refunds TO statcat_app;
--> statement-breakpoint
-- Product sales as revenue: each line that stands, on its date, less what was
-- paid back for returns of product sales on the day it went back.
CREATE VIEW public.product_sale_revenue AS
 SELECT b.shop_id, b.business_date, b.line_total_cents AS amount_cents, b.tax_cents, b.invoice_id
   FROM public.bulk_sales b
  WHERE b.voided_at IS NULL
UNION ALL
 SELECT c.shop_id, c.business_date, - c.amount_cents, - c.tax_cents, c.invoice_id
   FROM public.cash_refunds c
  WHERE c.sale_kind = 'bulk';
--> statement-breakpoint
-- Credit payments as revenue: each payment's share before tax, on the day it
-- came in, less what was paid back in cash for returns of credit sales.
CREATE VIEW public.credit_payment_revenue AS
 SELECT r.shop_id, r.business_date, r.amount_cents, r.tax_cents, s.invoice_id
   FROM public.deferred_payment_revenue r
     JOIN public.deferred_sales s ON s.id = r.deferred_sale_id
UNION ALL
 SELECT c.shop_id, c.business_date, - c.amount_cents, - c.tax_cents, c.invoice_id
   FROM public.cash_refunds c
  WHERE c.sale_kind = 'deferred';
--> statement-breakpoint
GRANT SELECT ON TABLE public.product_sale_revenue TO statcat_app;--> statement-breakpoint
GRANT SELECT ON TABLE public.credit_payment_revenue TO statcat_app;

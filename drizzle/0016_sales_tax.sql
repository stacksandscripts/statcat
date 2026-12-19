-- Sales tax on invoices (the owner, 2026-12-03: "add tax now").
--
--   tax_rates          the owner's rates, a name and a percent, set in
--                      Settings; switched off rather than deleted. Owner
--                      only (SC023).
--   business_settings  default_tax_rate_id, the rate a new invoice starts
--                      with.
--   buyers             tax_exempt_number: a buyer with one is exempt, and an
--                      invoice to them charges no tax (SC047).
--   invoices           tax_rate_id, and the rate's name and percent as they
--                      were when it was issued, copied with the parties and
--                      never changed after (SC045).
--   bulk_sales,        tax_percent (the invoice's, or 0 for a line that is
--   deferred_sales     not taxable; always 0 off an invoice) and tax_cents,
--                      generated, rounded half up to the cent per line.
--
-- Tax is collected for someone else, so it is not revenue. A cash invoice's
-- tax is tax_cents on its lines. A credit sale is owed total_cents plus
-- tax_cents, and each payment against it carries its share of the tax:
-- deferred_payment_revenue works that out, as the tax paid to date (in
-- proportion, rounded down) less the tax paid before it, so the payment that
-- settles a sale carries whatever tax is left, and the parts always add up to
-- the line's tax. Revenue from a payment is its amount less that share.

CREATE TABLE "tax_rates" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "tax_rates_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"percent" numeric(6, 3) NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	CONSTRAINT "tax_rates_name" CHECK ("tax_rates"."name" = btrim("tax_rates"."name") and char_length("tax_rates"."name") between 1 and 40),
	CONSTRAINT "tax_rates_percent" CHECK ("tax_rates"."percent" > 0 and "tax_rates"."percent" <= 100)
);
--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD COLUMN "tax_percent" numeric(6, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD COLUMN "tax_cents" bigint GENERATED ALWAYS AS (round(quantity::numeric * unit_price_cents * tax_percent / 100)::bigint) STORED;--> statement-breakpoint
ALTER TABLE "business_settings" ADD COLUMN "default_tax_rate_id" bigint;--> statement-breakpoint
ALTER TABLE "buyers" ADD COLUMN "tax_exempt_number" text;--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD COLUMN "tax_percent" numeric(6, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD COLUMN "tax_cents" bigint GENERATED ALWAYS AS (round(quantity::numeric * unit_price_cents * tax_percent / 100)::bigint) STORED;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "tax_rate_id" bigint;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "tax_name" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "tax_percent" numeric(6, 3);--> statement-breakpoint
ALTER TABLE "tax_rates" ADD CONSTRAINT "tax_rates_created_by_app_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_rates" ADD CONSTRAINT "tax_rates_updated_by_app_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tax_rates_name_uq" ON "tax_rates" USING btree (lower("name"));--> statement-breakpoint
ALTER TABLE "business_settings" ADD CONSTRAINT "business_settings_default_tax_rate_id_tax_rates_id_fk" FOREIGN KEY ("default_tax_rate_id") REFERENCES "public"."tax_rates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_tax_rate_id_tax_rates_id_fk" FOREIGN KEY ("tax_rate_id") REFERENCES "public"."tax_rates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD CONSTRAINT "bulk_sales_tax_percent" CHECK ("bulk_sales"."tax_percent" >= 0 and "bulk_sales"."tax_percent" <= 100 and ("bulk_sales"."invoice_id" is not null or "bulk_sales"."tax_percent" = 0));--> statement-breakpoint
ALTER TABLE "buyers" ADD CONSTRAINT "buyers_tax_exempt_number" CHECK ("buyers"."tax_exempt_number" is null or ("buyers"."tax_exempt_number" = btrim("buyers"."tax_exempt_number") and char_length("buyers"."tax_exempt_number") between 1 and 60));--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD CONSTRAINT "deferred_sales_tax_percent" CHECK ("deferred_sales"."tax_percent" >= 0 and "deferred_sales"."tax_percent" <= 100 and ("deferred_sales"."invoice_id" is not null or "deferred_sales"."tax_percent" = 0));--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_tax_when_issued" CHECK ("invoices"."status" = 'draft' or (("invoices"."tax_rate_id" is null) = ("invoices"."tax_percent" is null) and ("invoices"."tax_name" is null) = ("invoices"."tax_percent" is null)));--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_tax_draft" CHECK ("invoices"."status" = 'issued' or ("invoices"."tax_name" is null and "invoices"."tax_percent" is null));
--> statement-breakpoint
CREATE FUNCTION public.enforce_tax_rate() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NOT actor_is_owner() THEN
    RAISE EXCEPTION 'Only the owner can change the sales tax rates.'
      USING ERRCODE = 'SC023';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER tax_rates_owner BEFORE INSERT OR UPDATE ON public.tax_rates FOR EACH ROW EXECUTE FUNCTION public.enforce_tax_rate();--> statement-breakpoint
CREATE TRIGGER tax_rates_audit AFTER INSERT OR DELETE OR UPDATE ON public.tax_rates FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER tax_rates_initial_version BEFORE INSERT ON public.tax_rates FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();--> statement-breakpoint
CREATE TRIGGER tax_rates_no_delete BEFORE DELETE ON public.tax_rates FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
CREATE TRIGGER tax_rates_version BEFORE UPDATE ON public.tax_rates FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.tax_rates TO statcat_app;--> statement-breakpoint
GRANT SELECT, USAGE ON SEQUENCE public.tax_rates_id_seq TO statcat_app;--> statement-breakpoint
-- "Bill to" now says when the buyer is exempt, and under what number.
CREATE OR REPLACE FUNCTION public.invoice_bill_to(buyer bigint) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
           'name', b.name, 'contactName', b.contact_name, 'address', b.billing_address,
           'email', b.email, 'phone', b.phone, 'taxNumber', b.tax_number,
           'taxExemptNumber', b.tax_exempt_number))
    FROM buyers b WHERE b.id = buyer
$$;
--> statement-breakpoint
-- As before, and the tax: the rate's name and percent as they are now. The
-- rate must still be charged, and a buyer who is exempt is charged none
-- (SC047).
CREATE OR REPLACE FUNCTION public.issue_invoice_row(inv invoices) RETURNS invoices
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  prefix text;
  first integer;
  rate tax_rates%ROWTYPE;
BEGIN
  IF inv.tax_rate_id IS NULL THEN
    inv.tax_name := NULL;
    inv.tax_percent := NULL;
  ELSE
    SELECT * INTO rate FROM tax_rates WHERE id = inv.tax_rate_id;
    IF NOT rate.is_active THEN
      RAISE EXCEPTION 'The sales tax "%" is switched off. Choose another, or none.', rate.name
        USING ERRCODE = 'SC047';
    END IF;
    IF inv.buyer_id IS NOT NULL
       AND (SELECT tax_exempt_number FROM buyers WHERE id = inv.buyer_id) IS NOT NULL THEN
      RAISE EXCEPTION 'This buyer is exempt from sales tax, so the invoice charges none.'
        USING ERRCODE = 'SC047';
    END IF;
    inv.tax_name := rate.name;
    inv.tax_percent := rate.percent;
  END IF;

  -- One number at a time across the whole business, so two invoices issued
  -- together cannot take the same one; held to the end of the transaction.
  PERFORM pg_advisory_xact_lock(hashtext('statcat.invoice_number'));
  SELECT invoice_prefix, invoice_start INTO prefix, first FROM business_settings WHERE id = 1;
  prefix := coalesce(prefix, 'INV-');
  first := coalesce(first, 1001);
  inv.sequence := greatest(first, coalesce((SELECT max(sequence) FROM invoices), 0) + 1);
  inv.number := prefix || inv.sequence;
  inv.seller := invoice_seller();
  inv.bill_to := CASE WHEN inv.buyer_id IS NULL THEN NULL ELSE invoice_bill_to(inv.buyer_id) END;
  inv.issued_at := now();
  inv.draft_lines := NULL;
  RETURN inv;
END;
$$;
--> statement-breakpoint
-- As before, and an issued invoice keeps its tax (SC045).
CREATE OR REPLACE FUNCTION public.enforce_invoice() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  feature text := CASE NEW.kind WHEN 'credit' THEN 'credit' ELSE 'stock' END;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status = 'issued' THEN
    IF NEW.status <> 'issued' THEN
      RAISE EXCEPTION 'Invoice % has been issued and is never a draft again.', OLD.number
        USING ERRCODE = 'SC046';
    END IF;
    IF NEW.sequence IS DISTINCT FROM OLD.sequence OR NEW.number IS DISTINCT FROM OLD.number
       OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.shop_id IS DISTINCT FROM OLD.shop_id THEN
      RAISE EXCEPTION 'Invoice % keeps its number, kind and shop.', OLD.number
        USING ERRCODE = 'SC042';
    END IF;
    IF NEW.seller IS DISTINCT FROM OLD.seller OR NEW.bill_to IS DISTINCT FROM OLD.bill_to
       OR NEW.issued_at IS DISTINCT FROM OLD.issued_at
       OR NEW.tax_rate_id IS DISTINCT FROM OLD.tax_rate_id
       OR NEW.tax_name IS DISTINCT FROM OLD.tax_name
       OR NEW.tax_percent IS DISTINCT FROM OLD.tax_percent THEN
      RAISE EXCEPTION 'Invoice % keeps the details it was issued with.', OLD.number
        USING ERRCODE = 'SC045';
    END IF;
    RETURN NEW;
  END IF;

  -- A new invoice, or a draft being changed or issued. Nothing new is
  -- recorded in a feature that is switched off.
  IF (TG_OP = 'INSERT' OR NEW.status = 'issued' OR NEW.kind IS DISTINCT FROM OLD.kind)
     AND NOT feature_enabled(feature) THEN
    RAISE EXCEPTION 'The % feature is switched off, so nothing new can be recorded in it.', feature
      USING ERRCODE = 'SC033';
  END IF;

  -- A credit invoice is a paid feature (SC048, migrations 0012 and 0013).
  IF TG_OP = 'UPDATE' AND NEW.kind = 'credit'
     AND (NEW.status = 'issued' OR OLD.kind <> 'credit')
     AND NOT feature_licensed('invoices') THEN
    RAISE EXCEPTION 'This install''s subscription does not include invoices, so nothing new can be started in it. What is already recorded can still be paid, corrected and printed.'
      USING ERRCODE = 'SC048';
  END IF;

  IF NEW.status = 'draft' THEN
    NEW.sequence := NULL;
    NEW.number := NULL;
    NEW.seller := NULL;
    NEW.bill_to := NULL;
    NEW.issued_at := NULL;
    NEW.tax_name := NULL;
    NEW.tax_percent := NULL;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'This draft was voided, so it cannot be issued.'
      USING ERRCODE = 'SC046';
  END IF;
  RETURN issue_invoice_row(NEW);
END;
$$;
--> statement-breakpoint
-- As before, and each line is taxed at the invoice's percent or at none
-- (SC047).
CREATE OR REPLACE FUNCTION public.check_invoice_lines(invoice bigint) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  inv invoices%ROWTYPE;
BEGIN
  SELECT * INTO inv FROM invoices WHERE id = invoice;
  IF inv.id IS NULL THEN
    RETURN;
  END IF;
  IF inv.status = 'draft'
     AND (EXISTS (SELECT 1 FROM bulk_sales WHERE invoice_id = invoice)
          OR EXISTS (SELECT 1 FROM deferred_sales WHERE invoice_id = invoice)) THEN
    RAISE EXCEPTION 'A draft invoice has no lines until it is issued.'
      USING ERRCODE = 'SC046';
  END IF;
  IF EXISTS (SELECT 1 FROM bulk_sales l WHERE l.invoice_id = invoice AND l.voided_at IS NULL
               AND (inv.kind <> 'cash' OR inv.voided_at IS NOT NULL
                    OR l.shop_id <> inv.shop_id OR l.business_date <> inv.business_date))
     OR EXISTS (SELECT 1 FROM deferred_sales l WHERE l.invoice_id = invoice AND l.voided_at IS NULL
               AND (inv.kind <> 'credit' OR inv.voided_at IS NOT NULL
                    OR l.shop_id <> inv.shop_id OR l.business_date <> inv.business_date
                    OR l.buyer_id IS DISTINCT FROM inv.buyer_id)) THEN
    RAISE EXCEPTION 'Invoice % and its lines disagree: shop, date, buyer or kind, or it is voided with lines still live.',
      inv.number
      USING ERRCODE = 'SC042';
  END IF;
  IF EXISTS (SELECT 1 FROM bulk_sales l WHERE l.invoice_id = invoice
               AND l.tax_percent NOT IN (0, coalesce(inv.tax_percent, 0)))
     OR EXISTS (SELECT 1 FROM deferred_sales l WHERE l.invoice_id = invoice
               AND l.tax_percent NOT IN (0, coalesce(inv.tax_percent, 0))) THEN
    RAISE EXCEPTION 'Each line of invoice % is taxed at the invoice''s rate or not at all.',
      inv.number
      USING ERRCODE = 'SC047';
  END IF;
END;
$$;
--> statement-breakpoint
-- A credit sale is open while less has been paid against it than it came to
-- with its tax.
CREATE OR REPLACE FUNCTION public.credit_balance_open() RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM deferred_sales s
     WHERE s.voided_at IS NULL AND s.written_off_at IS NULL
       AND s.total_cents + s.tax_cents
           > coalesce((SELECT sum(p.amount_cents) FROM deferred_payments p
                        WHERE p.deferred_sale_id = s.id AND p.voided_at IS NULL), 0));
$$;
--> statement-breakpoint
-- As before (SC002 to SC005, SC037), with what is owed including the tax.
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
-- As before (SC004, SC006), with what is owed including the tax. A BEFORE
-- trigger sees the generated columns empty, so the tax is worked out as the
-- column is.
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

  owed := NEW.quantity * NEW.unit_price_cents
          + round(NEW.quantity::numeric * NEW.unit_price_cents * NEW.tax_percent / 100)::bigint;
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
-- Each live payment against a credit sale, split into revenue and the tax it
-- carries (see the head of this file). The payments are taken in the order
-- they were received, so a payment's share never changes when a later one is
-- added.
CREATE VIEW public.deferred_payment_revenue AS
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
            (floor((p.paid_to_date * s.tax_cents)::numeric / (s.total_cents + s.tax_cents))
             - floor(((p.paid_to_date - p.amount_cents) * s.tax_cents)::numeric
                     / (s.total_cents + s.tax_cents)))::bigint AS tax_cents
           FROM ( SELECT r.shop_id,
                    r.business_date,
                    r.deferred_sale_id,
                    r.id AS payment_id,
                    r.amount_cents,
                    sum(r.amount_cents) OVER (PARTITION BY r.deferred_sale_id
                                              ORDER BY r.business_date, r.id) AS paid_to_date
                   FROM public.deferred_payments r
                  WHERE r.voided_at IS NULL) p
             JOIN public.deferred_sales s ON s.id = p.deferred_sale_id) split;
--> statement-breakpoint
GRANT SELECT ON TABLE public.deferred_payment_revenue TO statcat_app;--> statement-breakpoint
-- As before, with tax_cents (generated, so empty in NEW) among the columns
-- a change may touch in a closed period; it follows the columns compared.
CREATE OR REPLACE FUNCTION public.enforce_closed_period() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  blocking_period bigint;
  -- Columns a change may touch in a closed period; see the header. The
  -- generated ones (search_vector and the totals) are listed because a BEFORE
  -- trigger sees them empty in NEW; each follows columns that are compared.
  free_columns CONSTANT text[] := ARRAY[
    'version', 'updated_at', 'updated_by',
    'search_vector', 'total_cents', 'line_total_cents',
    'buyer_id', 'brand_id', 'variety_id', 'category_id', 'staff_id', 'payee_id',
    'written_off_at', 'write_off_reason', 'sent_on', 'tax_cents'
  ];
BEGIN
  IF TG_OP = 'UPDATE'
     AND (to_jsonb(NEW) - free_columns) = (to_jsonb(OLD) - free_columns) THEN
    RETURN NEW;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT id INTO blocking_period
    FROM closed_periods
    WHERE shop_id = NEW.shop_id
      AND reopened_at IS NULL
      AND NEW.business_date BETWEEN period_start AND period_end
    LIMIT 1;

    IF blocking_period IS NOT NULL THEN
      RAISE EXCEPTION
        'Business date % is in a closed accounting period (id %).',
        NEW.business_date, blocking_period
        USING ERRCODE = 'SC001';
    END IF;
  END IF;

  -- Where the row came from must be open too, or closed history could be
  -- changed by redating it (or, before SC036, by moving it to another shop).
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT id INTO blocking_period
    FROM closed_periods
    WHERE shop_id = OLD.shop_id
      AND reopened_at IS NULL
      AND OLD.business_date BETWEEN period_start AND period_end
    LIMIT 1;

    IF blocking_period IS NOT NULL THEN
      RAISE EXCEPTION
        'Business date % is in a closed accounting period (id %).',
        OLD.business_date, blocking_period
        USING ERRCODE = 'SC001';
    END IF;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

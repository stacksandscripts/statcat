-- Invoices: one header over several lines of a sale.
--
-- A sale was one product per entry. A wholesaler's order, a clothing shop's
-- basket or a dispensary's receipt is several, under one number, to one buyer,
-- often with a due date and a printed copy. An invoice is that header:
--
--   cash    its lines are product sales (bulk_sales), paid there and then; a
--           buyer is optional, for a receipt with a name on it;
--   credit  its lines are credit sales (deferred_sales) to its buyer, which it
--           must name, with a due date if one was agreed.
--
-- The lines stay ordinary sales: they take stock, are costed, are corrected
-- and voided as before, and every report that counts sales counts them. What
-- the invoice adds is what they share and its number.
--
-- Numbers (the owner, 2026-12-03): one series for the whole business, every shop
-- drawing from it. A new invoice takes the next number after the highest
-- issued, or the owner's starting number if that is higher, after the
-- owner's prefix: INV-1001, INV-1002. Nothing is ever deleted, so the highest
-- issued only rises and a number is never given twice. The number is fixed
-- once given, and a prefix changed later applies to new invoices only.
--
--   SC042  An invoice and its lines agree: same shop, same date, a cash
--          invoice's lines are product sales and a credit invoice's are
--          credit sales to its buyer; a line stays on its invoice; a voided
--          invoice has no live lines; and its number, series place, kind and
--          shop never change. Checked at commit, so an invoice and its lines
--          (or a buyer merge across both) are written in any order.
CREATE TABLE "invoices" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "invoices_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"shop_id" bigint NOT NULL,
	"business_date" date NOT NULL,
	"kind" text NOT NULL,
	"sequence" integer NOT NULL,
	"number" text NOT NULL,
	"buyer_id" bigint,
	"buyer_source_text" text,
	"due_date" date,
	"notes" text,
	"version" integer DEFAULT 1 NOT NULL,
	"idempotency_key" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	CONSTRAINT "invoices_kind" CHECK ("invoices"."kind" in ('cash', 'credit')),
	CONSTRAINT "invoices_credit_buyer" CHECK ("invoices"."kind" = 'cash' or "invoices"."buyer_id" is not null),
	CONSTRAINT "invoices_due_on_credit" CHECK ("invoices"."kind" = 'credit' or "invoices"."due_date" is null),
	CONSTRAINT "invoices_due_not_before_sale" CHECK ("invoices"."due_date" is null or "invoices"."due_date" >= "invoices"."business_date")
);
--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD COLUMN "invoice_id" bigint;--> statement-breakpoint
ALTER TABLE "business_settings" ADD COLUMN "invoice_prefix" text DEFAULT 'INV-' NOT NULL;--> statement-breakpoint
ALTER TABLE "business_settings" ADD COLUMN "invoice_start" integer DEFAULT 1001 NOT NULL;--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD COLUMN "invoice_id" bigint;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_buyer_id_buyers_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "public"."buyers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_created_by_app_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_updated_by_app_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_voided_by_app_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_buyer_same_shop_fk" FOREIGN KEY ("shop_id","buyer_id") REFERENCES "public"."buyers"("shop_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_sequence_uq" ON "invoices" USING btree ("sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_number_uq" ON "invoices" USING btree ("number");--> statement-breakpoint
CREATE INDEX "invoices_date_idx" ON "invoices" USING btree ("business_date");--> statement-breakpoint
CREATE INDEX "invoices_buyer_idx" ON "invoices" USING btree ("buyer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_idempotency_uq" ON "invoices" USING btree ("idempotency_key") WHERE "invoices"."idempotency_key" is not null;--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD CONSTRAINT "bulk_sales_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD CONSTRAINT "deferred_sales_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bulk_sales_invoice_idx" ON "bulk_sales" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "deferred_sales_invoice_idx" ON "deferred_sales" USING btree ("invoice_id");--> statement-breakpoint
ALTER TABLE "business_settings" ADD CONSTRAINT "business_settings_invoice_prefix" CHECK ("business_settings"."invoice_prefix" = btrim("business_settings"."invoice_prefix") and char_length("business_settings"."invoice_prefix") <= 12);--> statement-breakpoint
ALTER TABLE "business_settings" ADD CONSTRAINT "business_settings_invoice_start" CHECK ("business_settings"."invoice_start" between 1 and 999999999);
--> statement-breakpoint
-- The next number of the business's series, given on insert; and what an
-- invoice may never change once given.
CREATE FUNCTION public.enforce_invoice() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  prefix text;
  first integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT feature_enabled(CASE NEW.kind WHEN 'credit' THEN 'credit' ELSE 'stock' END) THEN
      RAISE EXCEPTION 'The % feature is switched off, so nothing new can be recorded in it.',
        CASE NEW.kind WHEN 'credit' THEN 'credit' ELSE 'stock' END
        USING ERRCODE = 'SC033';
    END IF;
    -- One number at a time across the whole business, so two invoices saved
    -- together cannot take the same one; held to the end of the transaction.
    PERFORM pg_advisory_xact_lock(hashtext('statcat.invoice_number'));
    SELECT coalesce(invoice_prefix, 'INV-'), coalesce(invoice_start, 1001)
      INTO prefix, first
      FROM business_settings WHERE id = 1;
    prefix := coalesce(prefix, 'INV-');
    first := coalesce(first, 1001);
    NEW.sequence := greatest(first, coalesce((SELECT max(sequence) FROM invoices), 0) + 1);
    NEW.number := prefix || NEW.sequence;
    RETURN NEW;
  END IF;

  IF NEW.sequence IS DISTINCT FROM OLD.sequence OR NEW.number IS DISTINCT FROM OLD.number
     OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.shop_id IS DISTINCT FROM OLD.shop_id THEN
    RAISE EXCEPTION 'Invoice % keeps its number, kind and shop.', OLD.number
      USING ERRCODE = 'SC042';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- An invoice and its live lines agree (SC042). Run at commit by the deferred
-- triggers below.
CREATE FUNCTION public.check_invoice_lines(invoice bigint) RETURNS void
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
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.invoice_lines_agree() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_TABLE_NAME = 'invoices' THEN
    PERFORM check_invoice_lines(NEW.id);
  ELSIF NEW.invoice_id IS NOT NULL THEN
    PERFORM check_invoice_lines(NEW.invoice_id);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- A line stays on the invoice it was written with (SC042).
CREATE FUNCTION public.enforce_line_invoice_fixed() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.invoice_id IS DISTINCT FROM OLD.invoice_id THEN
    RAISE EXCEPTION '% % stays on the invoice it was written with.', TG_TABLE_NAME, OLD.id
      USING ERRCODE = 'SC042';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER invoices_rules BEFORE INSERT OR UPDATE ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.enforce_invoice();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER invoices_lines_agree AFTER INSERT OR UPDATE ON public.invoices DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.invoice_lines_agree();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER bulk_sales_invoice_agrees AFTER INSERT OR UPDATE ON public.bulk_sales DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.invoice_lines_agree();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER deferred_sales_invoice_agrees AFTER INSERT OR UPDATE ON public.deferred_sales DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.invoice_lines_agree();--> statement-breakpoint
CREATE TRIGGER bulk_sales_invoice_fixed BEFORE UPDATE OF invoice_id ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_line_invoice_fixed();--> statement-breakpoint
CREATE TRIGGER deferred_sales_invoice_fixed BEFORE UPDATE OF invoice_id ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_line_invoice_fixed();--> statement-breakpoint
-- What every dated, shop-owned entry has: an audit trail, no hard delete,
-- versions the database owns, a shop that is trading, a period that is open,
-- a date not far ahead, and a shop that stays.
CREATE TRIGGER invoices_audit AFTER INSERT OR DELETE OR UPDATE ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER invoices_no_delete BEFORE DELETE ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
CREATE TRIGGER invoices_initial_version BEFORE INSERT ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();--> statement-breakpoint
CREATE TRIGGER invoices_version BEFORE UPDATE ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();--> statement-breakpoint
CREATE TRIGGER invoices_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();--> statement-breakpoint
CREATE TRIGGER invoices_closed_period BEFORE INSERT OR UPDATE ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.enforce_closed_period();--> statement-breakpoint
CREATE TRIGGER invoices_entry_date BEFORE INSERT OR UPDATE OF business_date ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.enforce_entry_date();--> statement-breakpoint
CREATE TRIGGER invoices_links_fixed BEFORE UPDATE OF shop_id ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.enforce_fixed_links('shop_id');--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.invoices TO statcat_app;--> statement-breakpoint
GRANT SELECT, USAGE ON SEQUENCE public.invoices_id_seq TO statcat_app;

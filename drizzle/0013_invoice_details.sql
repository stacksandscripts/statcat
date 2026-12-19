-- Invoices fit to send to another company, and drafts before they are sent.
--
-- An invoice to a business has to say who sent it and who it is for, in the
-- detail a company's accounts office files it by: the seller's legal name,
-- address, contact and tax number and how to pay; the buyer's contact,
-- billing address and tax number; the buyer's own order reference; payment
-- terms; and when it was sent. None of it is required, so a walk-in sale or
-- a shop that never invoices a company needs none of it.
--
--   business_settings  the seller's details, set by the owner in Settings;
--   buyers             a buyer's billing details and the days it is given
--                      to pay, which a credit invoice to it starts with;
--   invoices           payment_terms_days (0 = due on receipt), whose due
--                      date is the invoice date plus the days; the buyer's
--                      reference; the day it was sent; and seller and
--                      bill_to, the two parties' details as printed.
--
-- Drafts (the owner, 2026-12-03): an invoice can be saved as a draft and issued
-- later. A draft has no number, no lines and takes no stock: what its form
-- held is kept in draft_lines and can be changed freely. Issuing it gives it
-- the next number of the series, copies the parties' details and writes its
-- lines as sales, which take stock as any sale does. An invoice issued is
-- never a draft again; a draft not wanted is voided like anything else, so
-- it stays in the history and its number is never missing from the series,
-- because it never had one. Invoices that existed before are issued ones.
--
--   SC045  seller and bill_to are copied by the database when the invoice is
--          issued and never change after, so a reprint is what was sent even
--          when the business moves or the buyer's address is corrected.
--   SC046  an issued invoice is never a draft again; a voided draft is not
--          issued; and a draft has no lines (its goods wait in draft_lines).
ALTER TABLE "invoices" ALTER COLUMN "sequence" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ALTER COLUMN "number" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "business_settings" ADD COLUMN "legal_name" text;--> statement-breakpoint
ALTER TABLE "business_settings" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "business_settings" ADD COLUMN "phone" text;--> statement-breakpoint
ALTER TABLE "business_settings" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "business_settings" ADD COLUMN "tax_number" text;--> statement-breakpoint
ALTER TABLE "business_settings" ADD COLUMN "payment_instructions" text;--> statement-breakpoint
ALTER TABLE "business_settings" ADD COLUMN "invoice_footer" text;--> statement-breakpoint
ALTER TABLE "buyers" ADD COLUMN "contact_name" text;--> statement-breakpoint
ALTER TABLE "buyers" ADD COLUMN "billing_address" text;--> statement-breakpoint
ALTER TABLE "buyers" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "buyers" ADD COLUMN "phone" text;--> statement-breakpoint
ALTER TABLE "buyers" ADD COLUMN "tax_number" text;--> statement-breakpoint
ALTER TABLE "buyers" ADD COLUMN "payment_terms_days" integer;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "status" text DEFAULT 'issued' NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "draft_lines" jsonb;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "issued_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "payment_terms_days" integer;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "customer_reference" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "sent_on" date;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "seller" jsonb;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "bill_to" jsonb;--> statement-breakpoint
ALTER TABLE "business_settings" ADD CONSTRAINT "business_settings_legal_name" CHECK ("business_settings"."legal_name" is null or ("business_settings"."legal_name" = btrim("business_settings"."legal_name") and char_length("business_settings"."legal_name") between 1 and 120));--> statement-breakpoint
ALTER TABLE "business_settings" ADD CONSTRAINT "business_settings_address" CHECK ("business_settings"."address" is null or ("business_settings"."address" = btrim("business_settings"."address") and char_length("business_settings"."address") between 1 and 400));--> statement-breakpoint
ALTER TABLE "business_settings" ADD CONSTRAINT "business_settings_phone" CHECK ("business_settings"."phone" is null or ("business_settings"."phone" = btrim("business_settings"."phone") and char_length("business_settings"."phone") between 1 and 40));--> statement-breakpoint
ALTER TABLE "business_settings" ADD CONSTRAINT "business_settings_email" CHECK ("business_settings"."email" is null or (char_length("business_settings"."email") <= 120 and "business_settings"."email" ~ '^[^@\s]+@[^@\s]+$'));--> statement-breakpoint
ALTER TABLE "business_settings" ADD CONSTRAINT "business_settings_tax_number" CHECK ("business_settings"."tax_number" is null or ("business_settings"."tax_number" = btrim("business_settings"."tax_number") and char_length("business_settings"."tax_number") between 1 and 40));--> statement-breakpoint
ALTER TABLE "business_settings" ADD CONSTRAINT "business_settings_payment_instructions" CHECK ("business_settings"."payment_instructions" is null or ("business_settings"."payment_instructions" = btrim("business_settings"."payment_instructions") and char_length("business_settings"."payment_instructions") between 1 and 1000));--> statement-breakpoint
ALTER TABLE "business_settings" ADD CONSTRAINT "business_settings_invoice_footer" CHECK ("business_settings"."invoice_footer" is null or ("business_settings"."invoice_footer" = btrim("business_settings"."invoice_footer") and char_length("business_settings"."invoice_footer") between 1 and 500));--> statement-breakpoint
ALTER TABLE "buyers" ADD CONSTRAINT "buyers_contact_name" CHECK ("buyers"."contact_name" is null or ("buyers"."contact_name" = btrim("buyers"."contact_name") and char_length("buyers"."contact_name") between 1 and 80));--> statement-breakpoint
ALTER TABLE "buyers" ADD CONSTRAINT "buyers_billing_address" CHECK ("buyers"."billing_address" is null or ("buyers"."billing_address" = btrim("buyers"."billing_address") and char_length("buyers"."billing_address") between 1 and 400));--> statement-breakpoint
ALTER TABLE "buyers" ADD CONSTRAINT "buyers_email" CHECK ("buyers"."email" is null or (char_length("buyers"."email") <= 120 and "buyers"."email" ~ '^[^@\s]+@[^@\s]+$'));--> statement-breakpoint
ALTER TABLE "buyers" ADD CONSTRAINT "buyers_phone" CHECK ("buyers"."phone" is null or ("buyers"."phone" = btrim("buyers"."phone") and char_length("buyers"."phone") between 1 and 40));--> statement-breakpoint
ALTER TABLE "buyers" ADD CONSTRAINT "buyers_tax_number" CHECK ("buyers"."tax_number" is null or ("buyers"."tax_number" = btrim("buyers"."tax_number") and char_length("buyers"."tax_number") between 1 and 40));--> statement-breakpoint
ALTER TABLE "buyers" ADD CONSTRAINT "buyers_payment_terms_days" CHECK ("buyers"."payment_terms_days" is null or "buyers"."payment_terms_days" between 0 and 365);--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_status" CHECK ("invoices"."status" in ('draft', 'issued'));--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_numbered_when_issued" CHECK (("invoices"."status" = 'issued') = ("invoices"."sequence" is not null) and ("invoices"."sequence" is null) = ("invoices"."number" is null) and ("invoices"."status" = 'issued' or "invoices"."issued_at" is null));--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_draft_lines" CHECK ("invoices"."draft_lines" is null or ("invoices"."status" = 'draft' and jsonb_typeof("invoices"."draft_lines") = 'array'));--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_sent_when_issued" CHECK ("invoices"."sent_on" is null or "invoices"."status" = 'issued');--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_terms" CHECK ("invoices"."payment_terms_days" is null or ("invoices"."kind" = 'credit' and "invoices"."payment_terms_days" between 0 and 365 and "invoices"."due_date" = "invoices"."business_date" + "invoices"."payment_terms_days"));--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_customer_reference" CHECK ("invoices"."customer_reference" is null or ("invoices"."customer_reference" = btrim("invoices"."customer_reference") and char_length("invoices"."customer_reference") between 1 and 60));--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_sent_not_before_sale" CHECK ("invoices"."sent_on" is null or "invoices"."sent_on" >= "invoices"."business_date");--> statement-breakpoint
-- The parties as printed: what the business and the buyer had on file at the
-- moment of issue. Fields left empty are left out.
CREATE FUNCTION public.invoice_seller() RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
           'name', s.name, 'legalName', s.legal_name, 'address', s.address,
           'phone', s.phone, 'email', s.email, 'taxNumber', s.tax_number,
           'paymentInstructions', s.payment_instructions, 'footer', s.invoice_footer))
    FROM business_settings s WHERE s.id = 1
$$;
--> statement-breakpoint
CREATE FUNCTION public.invoice_bill_to(buyer bigint) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
           'name', b.name, 'contactName', b.contact_name, 'address', b.billing_address,
           'email', b.email, 'phone', b.phone, 'taxNumber', b.tax_number))
    FROM buyers b WHERE b.id = buyer
$$;
--> statement-breakpoint
-- What an invoice is given when it is issued: the next number of the series,
-- the parties as they stand now and the moment, whatever the statement said.
CREATE FUNCTION public.issue_invoice_row(inv invoices) RETURNS invoices
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  prefix text;
  first integer;
BEGIN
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
       OR NEW.issued_at IS DISTINCT FROM OLD.issued_at THEN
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

  -- A credit invoice is a paid feature (SC048, migration 0012). A new one is
  -- checked by invoices_licensed; issuing a credit draft, or making a draft
  -- a credit one, starts one too.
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
-- As before, and a draft has no lines (SC046).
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
END;
$$;
--> statement-breakpoint
-- The day an invoice was sent is when it left the shop, not part of the
-- sale: an invoice dated in a month since closed can still be marked sent,
-- as a write-off can be recorded. As before, with sent_on among the columns
-- a change may touch in a closed period.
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
    'written_off_at', 'write_off_reason', 'sent_on'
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

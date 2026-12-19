-- Every feature is free: nothing in the database asks about a licence.
--
-- Statcat is open source, and credit sales, cash loans and invoices billed to
-- a buyer are part of it like everything else. This takes out what
-- migrations 0007 and 0012 added to charge for them:
--
--   the SC048 triggers on deferred_sales, cash_loans and invoices, the same
--   check inside enforce_invoice, and the functions they called (enforce_feature_licensed, feature_licensed,
--   licence_payload);
--   the licences table, which held the signed licences an install received;
--   install_identity, the install's id, which only a licence ever referred to;
--   refuse_row_change, which guarded those two tables and nothing else.
--
-- SC048 is retired and never reused. A feature switched off in Settings is
-- still refused (SC033): that is the owner's choice, and it stays.
--
-- No books are touched. The two tables held no business records, and what the
-- audit trail recorded about them stays in the audit trail.

-- enforce_invoice as migration 0016 left it, without the licence check on
-- issuing a credit draft or making a draft a credit one.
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
DROP TRIGGER deferred_sales_licensed ON public.deferred_sales;
--> statement-breakpoint
DROP TRIGGER cash_loans_licensed ON public.cash_loans;
--> statement-breakpoint
DROP TRIGGER invoices_licensed ON public.invoices;
--> statement-breakpoint
DROP FUNCTION public.enforce_feature_licensed();
--> statement-breakpoint
DROP FUNCTION public.feature_licensed(text);
--> statement-breakpoint
DROP FUNCTION public.licence_payload(text);
--> statement-breakpoint
DROP TABLE "licences";
--> statement-breakpoint
DROP TABLE "install_identity";
--> statement-breakpoint
DROP FUNCTION public.refuse_row_change();

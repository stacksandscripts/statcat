-- Two rules the final review before v0.1.0 found kept only by the application
-- (2026-12-06).
--
-- 1. A closed period and the links of its entries.
--
-- Migration 0003 lets a change to an entry's buyer, brand, product name,
-- category, staff member or payee through a closed period, because a merge
-- repoints them and changes no figure. But the rule asked only which columns
-- changed, not why: any update of those columns passed, so an expense in a
-- closed month could be re-filed under another category, or given another
-- payee, by anything that reached the table. The correction pages refuse a
-- closed entry before that; the database did not.
--
-- A link may now change in a closed period only to follow a merge: the row it
-- pointed at must be merged into the row it points at now. Merging marks the
-- absorbed row first and repoints second (lib/revenue/reference-data.ts), so
-- each repoint can be told from a re-filing. Anything else is SC001.
--
-- 2. An issued invoice with nothing on it.
--
-- A line of an issued invoice can be voided on its own, as a correction. When
-- the last one went, the invoice stayed: issued, numbered, totalling nothing,
-- and shown as paid. Voiding the invoice is the way to say it should not have
-- been issued, and takes its lines with it. An issued invoice that is not
-- voided now keeps at least one live line (SC062), checked when the
-- transaction ends, so voiding an invoice and its lines together still works.

CREATE OR REPLACE FUNCTION public.enforce_closed_period() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  blocking_period bigint;
  -- Columns a change may touch in a closed period; see migration 0003. The
  -- generated ones (search_vector and the totals) are listed because a BEFORE
  -- trigger sees them empty in NEW; each follows columns that are compared.
  free_columns CONSTANT text[] := ARRAY[
    'version', 'updated_at', 'updated_by',
    'search_vector', 'total_cents', 'line_total_cents',
    'buyer_id', 'brand_id', 'variety_id', 'category_id', 'staff_id', 'payee_id',
    'written_off_at', 'write_off_reason', 'sent_on', 'tax_cents'
  ];
  link record;
  was bigint;
  now_is bigint;
  follows_merge boolean := true;
  merged boolean;
BEGIN
  IF TG_OP = 'UPDATE'
     AND (to_jsonb(NEW) - free_columns) = (to_jsonb(OLD) - free_columns) THEN
    -- Only free columns changed. The links among them are free for a merge
    -- alone: each one that changed must have followed its row to the row it
    -- was merged into.
    FOR link IN
      SELECT * FROM (VALUES
        ('buyer_id', 'buyers'), ('brand_id', 'brands'), ('variety_id', 'varieties'),
        ('category_id', 'expense_categories'), ('staff_id', 'staff'), ('payee_id', 'payees')
      ) AS l(col, tbl)
    LOOP
      was := (to_jsonb(OLD) ->> link.col)::bigint;
      now_is := (to_jsonb(NEW) ->> link.col)::bigint;
      IF was IS DISTINCT FROM now_is THEN
        IF was IS NULL OR now_is IS NULL THEN
          follows_merge := false;
        ELSE
          EXECUTE format('SELECT merged_into = $2 FROM public.%I WHERE id = $1', link.tbl)
            INTO merged USING was, now_is;
          follows_merge := follows_merge AND coalesce(merged, false);
        END IF;
      END IF;
    END LOOP;
    IF follows_merge THEN
      RETURN NEW;
    END IF;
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
--> statement-breakpoint
-- As migration 0016 left it, and an issued invoice that is not voided keeps
-- at least one live line (SC062).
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
  IF inv.status = 'issued' AND inv.voided_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM bulk_sales l WHERE l.invoice_id = invoice AND l.voided_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM deferred_sales l WHERE l.invoice_id = invoice AND l.voided_at IS NULL) THEN
    RAISE EXCEPTION 'Invoice % would have no lines left. Void the invoice instead.', inv.number
      USING ERRCODE = 'SC062';
  END IF;
END;
$$;

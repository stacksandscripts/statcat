-- Closed periods hold for everyone, and cover every dated entry (the owner's
-- decision in the pre-release review, 2026-12-03).
--
-- Until now an administrator or the owner could still write into, correct or
-- void an entry in a closed period, and a CSV import (an administrator's) went
-- straight in. Credit sales, loans, stock entries and pack receipts were not
-- covered at all. A closed period now means the figures in it are final until
-- someone reopens it, which leaves a record of who did and when.
--
-- What still goes through, because it changes no figure in the period:
--   - a merge, which repoints a buyer, brand, product name, category, staff
--     member or payee to the row it was merged into;
--   - writing off a loan or credit sale: the sale or loan was real and stays
--     counted where it was; the bad debt is dated the day it is written off;
--   - the bookkeeping columns every update touches (version, updated_at,
--     updated_by) and the generated ones (search_vector, the totals).
-- Anything else that changes a row dated in a closed period, or a new row
-- dated in one, is refused with SC001, as before.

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
    'written_off_at', 'write_off_reason'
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
--> statement-breakpoint
CREATE TRIGGER deferred_sales_closed_period BEFORE INSERT OR UPDATE ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_closed_period();
--> statement-breakpoint
CREATE TRIGGER cash_loans_closed_period BEFORE INSERT OR UPDATE ON public.cash_loans FOR EACH ROW EXECUTE FUNCTION public.enforce_closed_period();
--> statement-breakpoint
CREATE TRIGGER stock_movements_closed_period BEFORE INSERT OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.enforce_closed_period();
--> statement-breakpoint
CREATE TRIGGER pack_receipts_closed_period BEFORE INSERT OR UPDATE ON public.pack_receipts FOR EACH ROW EXECUTE FUNCTION public.enforce_closed_period();
--> statement-breakpoint

-- --- SC039: only an administrator or the owner writes off a credit sale ------
-- A write-off gives up money the shop is owed. It was granted to members with
-- voiding and kept when voiding moved to administrators; the owner has now
-- decided it is an administrator's, like writing off a loan.
CREATE FUNCTION public.enforce_credit_write_off() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.written_off_at IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.written_off_at IS NULL)
     AND current_user = 'statcat_app'
     AND current_actor_role() NOT IN ('admin', 'owner') THEN
    RAISE EXCEPTION 'Only an administrator or the owner can write off a debt.'
      USING ERRCODE = 'SC039';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER deferred_sales_write_off_role BEFORE INSERT OR UPDATE OF written_off_at ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_credit_write_off();

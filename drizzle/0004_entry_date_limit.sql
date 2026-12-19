-- An entry cannot be dated far in the future (SC040).
--
-- Any date was accepted, so a mistyped year (2062 for 2026) put a figure where
-- no report would show it until that year came. A date may now be at most a
-- few days ahead of today on the business's clock: seven unless the install
-- says otherwise.
--
-- The limit is the setting statcat.entry_days_ahead, read each time, so an
-- install that enters further in advance can raise it without a migration:
--
--   ALTER DATABASE <name> SET statcat.entry_days_ahead = '30';
--
-- (new connections pick it up). It guards against a slip of the hand, not
-- against a determined account: anything that can run SQL can set it. The test
-- suites raise it for their own connections, because they date their entries
-- in years no real day reaches.
--
-- Only a new date is checked: an insert, or an update that changes
-- business_date. An entry already dated further ahead can still be corrected
-- or voided, which is how it gets fixed.

CREATE FUNCTION public.entry_days_ahead() RETURNS integer
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  raw text := nullif(btrim(current_setting('statcat.entry_days_ahead', true)), '');
BEGIN
  IF raw IS NULL THEN
    RETURN 7;
  END IF;
  IF raw !~ '^[0-9]{1,6}$' THEN
    RAISE EXCEPTION 'statcat.entry_days_ahead must be a whole number of days, not "%".', raw
      USING ERRCODE = 'SC040';
  END IF;
  RETURN raw::integer;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.enforce_entry_date() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  today date;
  latest date;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.business_date IS NOT DISTINCT FROM OLD.business_date THEN
    RETURN NEW;
  END IF;

  -- Today where the business is; UTC until its settings are saved.
  today := (now() AT TIME ZONE coalesce(
    (SELECT timezone FROM business_settings WHERE id = 1), 'UTC'))::date;
  latest := today + entry_days_ahead();

  IF NEW.business_date > latest THEN
    RAISE EXCEPTION
      'Business date % is too far ahead: the latest date an entry can take today is %.',
      NEW.business_date, latest
      USING ERRCODE = 'SC040';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER bulk_sales_entry_date BEFORE INSERT OR UPDATE OF business_date ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_entry_date();
--> statement-breakpoint
CREATE TRIGGER cash_loans_entry_date BEFORE INSERT OR UPDATE OF business_date ON public.cash_loans FOR EACH ROW EXECUTE FUNCTION public.enforce_entry_date();
--> statement-breakpoint
CREATE TRIGGER counter_revenue_lines_entry_date BEFORE INSERT OR UPDATE OF business_date ON public.counter_revenue_lines FOR EACH ROW EXECUTE FUNCTION public.enforce_entry_date();
--> statement-breakpoint
CREATE TRIGGER daily_revenue_entry_date BEFORE INSERT OR UPDATE OF business_date ON public.daily_revenue FOR EACH ROW EXECUTE FUNCTION public.enforce_entry_date();
--> statement-breakpoint
CREATE TRIGGER deferred_payments_entry_date BEFORE INSERT OR UPDATE OF business_date ON public.deferred_payments FOR EACH ROW EXECUTE FUNCTION public.enforce_entry_date();
--> statement-breakpoint
CREATE TRIGGER deferred_sales_entry_date BEFORE INSERT OR UPDATE OF business_date ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_entry_date();
--> statement-breakpoint
CREATE TRIGGER expenses_entry_date BEFORE INSERT OR UPDATE OF business_date ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.enforce_entry_date();
--> statement-breakpoint
CREATE TRIGGER loan_repayments_entry_date BEFORE INSERT OR UPDATE OF business_date ON public.loan_repayments FOR EACH ROW EXECUTE FUNCTION public.enforce_entry_date();
--> statement-breakpoint
CREATE TRIGGER pack_receipts_entry_date BEFORE INSERT OR UPDATE OF business_date ON public.pack_receipts FOR EACH ROW EXECUTE FUNCTION public.enforce_entry_date();
--> statement-breakpoint
CREATE TRIGGER stock_movements_entry_date BEFORE INSERT OR UPDATE OF business_date ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.enforce_entry_date();

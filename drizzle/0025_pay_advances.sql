-- Advances on pay (the owner, 2026-12-05).
--
-- An advance is pay handed over early. It is an expense like any other pay,
-- of the kind 'advance', recorded on the day the money left. It is settled
-- by later pay: the owner pays the person less than they are due and says
-- how much was taken off (advance_settled_cents on that pay), so the amount
-- of every expense stays what was actually paid that day and nothing is
-- counted twice. No interest, and no licence needed.
--
-- What a person still owes is their advances less what later pay has taken
-- off, over entries that are not voided, in every shop.
--
--   SC059  Pay cannot take off more than the person owes in advances.
--          Checked whenever an advance or a settlement is recorded, changed
--          or voided, so an advance already taken off later pay cannot be
--          voided or cut below what was taken off.
--   SC060  Advances, and taking them off pay, are the owner's to record, as
--          a person's pay terms are (SC057).

ALTER TABLE "expenses" DROP CONSTRAINT "expenses_pay_kind";--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "advance_settled_cents" bigint;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_advance_settled" CHECK ("expenses"."advance_settled_cents" is null or ("expenses"."advance_settled_cents" > 0 and "expenses"."pay_kind" in ('regular', 'bonus')));--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_pay_kind" CHECK ("expenses"."pay_kind" in ('regular', 'bonus', 'advance'));--> statement-breakpoint
CREATE FUNCTION public.staff_advance_owed(p_staff bigint) RETURNS bigint
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT coalesce(sum(amount_cents) FILTER (WHERE pay_kind = 'advance'), 0)
       - coalesce(sum(advance_settled_cents), 0)
    FROM expenses
   WHERE staff_id = p_staff AND voided_at IS NULL;
$$;
--> statement-breakpoint
CREATE FUNCTION public.enforce_advance_owner() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF current_user <> 'statcat_app' OR actor_is_owner() THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.pay_kind = 'advance' OR NEW.advance_settled_cents IS NOT NULL THEN
      RAISE EXCEPTION 'Only the owner records an advance or takes one off pay.'
        USING ERRCODE = 'SC060';
    END IF;
  ELSIF (NEW.pay_kind IS DISTINCT FROM OLD.pay_kind
          AND 'advance' IN (coalesce(NEW.pay_kind, ''), coalesce(OLD.pay_kind, '')))
     OR NEW.advance_settled_cents IS DISTINCT FROM OLD.advance_settled_cents THEN
    RAISE EXCEPTION 'Only the owner records an advance or takes one off pay.'
      USING ERRCODE = 'SC060';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.enforce_advance_balance() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_staff bigint;
BEGIN
  -- Only entries that are, or were, an advance or a settlement matter.
  IF NOT (
    NEW.pay_kind = 'advance' OR NEW.advance_settled_cents IS NOT NULL
    OR (TG_OP = 'UPDATE' AND (OLD.pay_kind = 'advance' OR OLD.advance_settled_cents IS NOT NULL))
  ) IS TRUE THEN
    RETURN NULL;
  END IF;

  FOR v_staff IN
    SELECT DISTINCT s FROM unnest(ARRAY[NEW.staff_id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.staff_id END]) AS s
     WHERE s IS NOT NULL ORDER BY s
  LOOP
    -- One at a time for each person, so two entries saved together cannot
    -- both pass against the same balance.
    PERFORM pg_advisory_xact_lock(hashtext('statcat_staff_advance'), v_staff::integer);
    IF staff_advance_owed(v_staff) < 0 THEN
      RAISE EXCEPTION 'Staff member % would have more taken off pay than they owe in advances.', v_staff
        USING ERRCODE = 'SC059';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER expenses_advance_owner BEFORE INSERT OR UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.enforce_advance_owner();--> statement-breakpoint
CREATE TRIGGER expenses_advance_balance AFTER INSERT OR UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.enforce_advance_balance();

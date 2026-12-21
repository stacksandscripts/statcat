-- The hour the business's day ends (a club open past midnight, 2026-12-19).
--
-- A day ended at midnight, so a sale entered at 4am after a night's trading
-- was dated the next day unless someone changed the date, and the night's
-- takings were split across two days.
--
--   business_settings.day_ends_hour  0 to 11: the hour, in the business's
--                                    timezone, its day ends. 0 (midnight)
--                                    for every install until the owner
--                                    changes it. At 6, 4am on the 20th is
--                                    still the 19th.
--   business_day_at(p_at)            the business's day at a moment.
--   business_today()                 the business's day now. What
--                                    enforce_entry_date (SC040), the drafts
--                                    an assistant proposes (SC079) and a
--                                    product's cost history read as today.
--
-- Only "today" moves: a stored business_date is a day, and stays the day it
-- names. The app reckons the same day (lib/reporting/today-in.ts).

ALTER TABLE "business_settings" ADD COLUMN "day_ends_hour" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "business_settings" ADD CONSTRAINT "business_settings_day_ends_hour" CHECK ("business_settings"."day_ends_hour" between 0 and 11);
--> statement-breakpoint
CREATE FUNCTION public.business_day_at(p_at timestamp with time zone) RETURNS date
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  -- Local time where the business is (UTC until its settings are saved),
  -- less the hours after midnight that still belong to the day before.
  SELECT ((p_at AT TIME ZONE coalesce(s.timezone, 'UTC'))
          - make_interval(hours => coalesce(s.day_ends_hour, 0)))::date
    FROM (SELECT 1) one
    LEFT JOIN business_settings s ON s.id = 1;
$$;
--> statement-breakpoint
CREATE FUNCTION public.business_today() RETURNS date
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT business_day_at(now());
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.enforce_entry_date() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  today date;
  latest date;
  earliest date;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.business_date IS NOT DISTINCT FROM OLD.business_date THEN
    RETURN NEW;
  END IF;

  -- The business's day, which ends at its day_ends_hour.
  today := business_today();
  latest := today + entry_days_ahead();

  IF NEW.business_date > latest THEN
    RAISE EXCEPTION
      'Business date % is too far ahead: the latest date an entry can take today is %.',
      NEW.business_date, latest
      USING ERRCODE = 'SC040';
  END IF;

  earliest := entry_earliest_date();
  IF NEW.business_date < earliest THEN
    RAISE EXCEPTION
      'Business date % is too early: the earliest date an entry can take is %.',
      NEW.business_date, earliest
      USING ERRCODE = 'SC080';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.prepare_claude_draft() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  k record;
  category bigint;
  today date;
  latest date;
BEGIN
  NEW.created_at := now();
  NEW.updated_at := now();
  NEW.expires_at := now() + interval '48 hours';
  IF NEW.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'A draft is not made closed.' USING ERRCODE = 'SC078';
  END IF;
  SELECT made_by, scopes, all_shops, revoked_at, expires_at INTO k
    FROM claude_keys WHERE id = NEW.key_id;
  IF NOT FOUND OR k.revoked_at IS NOT NULL OR k.expires_at <= now()
     OR NOT EXISTS (SELECT 1 FROM app_users
                     WHERE id = k.made_by AND role = 'owner' AND status = 'active') THEN
    RAISE EXCEPTION 'That key is not in force, so it cannot draft.' USING ERRCODE = 'SC079';
  END IF;
  IF NOT ('drafts' = ANY (k.scopes)) THEN
    RAISE EXCEPTION 'That key cannot draft. The owner can make a key that does.' USING ERRCODE = 'SC079';
  END IF;
  IF NEW.made_by IS DISTINCT FROM k.made_by
     OR (current_user = 'statcat_app' AND NEW.made_by IS DISTINCT FROM current_actor_id()) THEN
    RAISE EXCEPTION 'A draft is made as the owner whose key proposed it.' USING ERRCODE = 'SC079';
  END IF;
  IF NOT user_may_work_in(k.made_by, NEW.shop_id)
     OR NOT (k.all_shops OR EXISTS (SELECT 1 FROM claude_key_shops
                                     WHERE key_id = NEW.key_id AND shop_id = NEW.shop_id)) THEN
    RAISE EXCEPTION 'That key does not read shop %, so it cannot draft there.', NEW.shop_id
      USING ERRCODE = 'SC079';
  END IF;
  -- Keyed by the key, so two drafts at once cannot both slip under the limit.
  PERFORM pg_advisory_xact_lock(hashtext('claude_drafts'), NEW.key_id::int);
  IF (SELECT count(*) FROM claude_drafts
       WHERE key_id = NEW.key_id AND closed_at IS NULL AND expires_at > now()) >= 50 THEN
    RAISE EXCEPTION 'That key already has 50 drafts waiting. Confirm or discard some first.'
      USING ERRCODE = 'SC079';
  END IF;
  IF NEW.kind = 'expense' THEN
    category := CASE WHEN NEW.proposal->>'categoryId' ~ '^[0-9]{1,18}$'
                     THEN (NEW.proposal->>'categoryId')::bigint END;
    IF category IS NULL OR NOT EXISTS (SELECT 1 FROM expense_categories WHERE id = category) THEN
      RAISE EXCEPTION 'A drafted expense names a category.' USING ERRCODE = 'SC079';
    END IF;
    IF EXISTS (SELECT 1 FROM expense_categories WHERE id = category AND pays_staff) THEN
      RAISE EXCEPTION 'Pay is never drafted: record it on the Pay page.' USING ERRCODE = 'SC079';
    END IF;
    -- The day an entry may take (SC040), checked here so the assistant hears
    -- it rather than the person who opens the draft.
    IF coalesce(NEW.proposal->>'businessDate', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
      RAISE EXCEPTION 'A drafted expense names its day, as YYYY-MM-DD.' USING ERRCODE = 'SC079';
    END IF;
    today := business_today();
    latest := today + entry_days_ahead();
    IF (NEW.proposal->>'businessDate')::date > latest THEN
      RAISE EXCEPTION 'A drafted expense can be dated % at the latest today.', latest
        USING ERRCODE = 'SC079';
    END IF;
    -- Nor before the earliest day an entry may take (SC080).
    IF (NEW.proposal->>'businessDate')::date < entry_earliest_date() THEN
      RAISE EXCEPTION 'A drafted expense can be dated % at the earliest.', entry_earliest_date()
        USING ERRCODE = 'SC079';
    END IF;
  ELSIF NEW.entry_kind = 'expense' AND EXISTS (
          SELECT 1 FROM expenses e JOIN expense_categories c ON c.id = e.category_id
           WHERE e.id = NEW.entry_id AND c.pays_staff) THEN
    RAISE EXCEPTION 'Pay is never drafted: correct it on the expense itself.' USING ERRCODE = 'SC079';
  END IF;
  -- Nor does a correction turn another expense into pay.
  IF NEW.kind = 'correct' AND NEW.entry_kind = 'expense'
     AND NEW.proposal->>'categoryId' ~ '^[0-9]{1,18}$'
     AND EXISTS (SELECT 1 FROM expense_categories
                  WHERE id = (NEW.proposal->>'categoryId')::bigint AND pays_staff) THEN
    RAISE EXCEPTION 'Pay is never drafted: a correction cannot move an expense into a pay category.'
      USING ERRCODE = 'SC079';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.record_product_cost() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  day date;
BEGIN
  IF NEW.cost_cents IS NULL THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.cost_cents IS NOT DISTINCT FROM OLD.cost_cents THEN
    RETURN NULL;
  END IF;

  IF EXISTS (SELECT 1 FROM product_costs WHERE product_id = NEW.id) THEN
    -- The business's day (business_today, migration 0048).
    day := business_today();
  ELSE
    day := DATE '2000-01-01';
  END IF;

  INSERT INTO product_costs (product_id, effective_date, cost_cents)
  VALUES (NEW.id, day, NEW.cost_cents)
  ON CONFLICT (product_id, effective_date) DO UPDATE SET cost_cents = EXCLUDED.cost_cents;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.business_day_at(timestamp with time zone) TO statcat_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.business_today() TO statcat_app;

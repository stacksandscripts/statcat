-- Review fixes (2026-12-17) for AI access drafts and the call log.
--
--   prepare_claude_draft  a draft that could never be confirmed is refused
--                         when it is proposed (SC079), so the assistant hears
--                         it and not the person who opens the draft: a
--                         drafted expense dated past the latest day an entry
--                         may take (SC040's limit), and a correction that
--                         would move an expense into a pay category. Pay was
--                         already refused, but only by the category the entry
--                         had, not the one proposed.
--   activity_log          an index on an AI access key's calls, newest first,
--                         so the AI access page finds when each key was last
--                         used without reading every call. Calls are kept,
--                         as every log is.

CREATE INDEX "activity_log_claude_key_idx" ON "activity_log" USING btree (("detail" ->> 'key_id'),"occurred_at" DESC NULLS LAST) WHERE "activity_log"."action" = 'claude_call';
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
    today := (now() AT TIME ZONE coalesce(
      (SELECT timezone FROM business_settings WHERE id = 1), 'UTC'))::date;
    latest := today + entry_days_ahead();
    IF (NEW.proposal->>'businessDate')::date > latest THEN
      RAISE EXCEPTION 'A drafted expense can be dated % at the latest today.', latest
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

-- Wording review (the owner, 2026-12-18): refusals say what happened in words a
-- person uses, and each says one cause.
--
--   AI access keys
--          The page and menu are "AI access", for any assistant, so the key
--          refusals (SC076, SC077) no longer say "Claude key". Their codes and
--          rules are unchanged; only the sentences are.
--
--   Bills and repeating bills
--          SC070 and SC072 each covered several unrelated rules, so their one
--          sentence had to list them all. Each rule now has its own code:
--   SC070  A bill with payments is not voided, moved to another shop, dated
--          after them or made smaller than what was paid (unchanged).
--   SC072  Only an administrator or the owner sets up or changes a
--          repeating bill (unchanged).
--   SC086  A bill or repeating bill is not filed under a category that pays
--          staff or is the app's own.
--   SC087  A bill's supplier, or a repeating bill's payee, is paid under its
--          category.
--   SC088  A voided bill stays voided.
--   SC089  A repeating bill stays in its shop, and how often it comes and its
--          first date are fixed once a period has been added or skipped.

CREATE OR REPLACE FUNCTION public.enforce_claude_key_owner() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  -- The schema owner's own connection (npm run claude-key, tests) names no actor.
  IF current_user = 'statcat_app' AND NOT actor_is_owner() THEN
    RAISE EXCEPTION 'Only the owner makes, renames or revokes AI access keys.' USING ERRCODE = 'SC076';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.prepare_claude_key() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  -- The expiry window is measured from here, and claude_key_shops uses it to
  -- tell that the key was made in its own transaction.
  NEW.created_at := now();
  NEW.updated_at := now();
  IF NOT EXISTS (SELECT 1 FROM app_users
                  WHERE id = NEW.made_by AND role = 'owner' AND status = 'active') THEN
    RAISE EXCEPTION 'An AI access key is made by an active owner.' USING ERRCODE = 'SC076';
  END IF;
  IF current_user = 'statcat_app' AND NEW.made_by IS DISTINCT FROM current_actor_id() THEN
    RAISE EXCEPTION 'An AI access key is made by the owner who is signed in.' USING ERRCODE = 'SC076';
  END IF;
  IF NEW.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'An AI access key is not made revoked.' USING ERRCODE = 'SC077';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.enforce_claude_key_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.token_hash IS DISTINCT FROM OLD.token_hash
     OR NEW.token_hint IS DISTINCT FROM OLD.token_hint
     OR NEW.made_by IS DISTINCT FROM OLD.made_by
     OR NEW.all_shops IS DISTINCT FROM OLD.all_shops
     OR NEW.scopes IS DISTINCT FROM OLD.scopes
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'What an AI access key can read, and when it expires, are fixed once it is made. Make a new key instead.'
      USING ERRCODE = 'SC077';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND (
       NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
       OR NEW.revoked_by IS DISTINCT FROM OLD.revoked_by
       OR NEW.revoke_reason IS DISTINCT FROM OLD.revoke_reason
       OR NEW.label IS DISTINCT FROM OLD.label) THEN
    RAISE EXCEPTION 'That key has already been revoked, so it stays as it is. Reload the page to see it.' USING ERRCODE = 'SC077';
  END IF;
  IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
     AND current_user = 'statcat_app' AND NEW.revoked_by IS DISTINCT FROM current_actor_id() THEN
    RAISE EXCEPTION 'An AI access key is revoked by the owner who is signed in.' USING ERRCODE = 'SC076';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.check_claude_key_shops() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  listed boolean;
BEGIN
  listed := EXISTS (SELECT 1 FROM claude_key_shops WHERE key_id = NEW.id);
  IF NOT NEW.all_shops AND NOT listed THEN
    RAISE EXCEPTION 'Choose at least one shop for this key, or every shop.'
      USING ERRCODE = 'SC077';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.enforce_claude_key_shop() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  k record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'The shops an AI access key can read are fixed once it is made. Make a new key instead.'
      USING ERRCODE = 'SC077';
  END IF;
  -- Named columns: the application role cannot select token_hash.
  SELECT all_shops, created_at, revoked_at, made_by INTO k FROM claude_keys WHERE id = NEW.key_id;
  IF k.all_shops THEN
    RAISE EXCEPTION 'That key already reads every shop.' USING ERRCODE = 'SC077';
  END IF;
  -- now() is the start of this transaction, as was the key's created_at if
  -- the key was made in it.
  IF k.created_at IS DISTINCT FROM now() OR k.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'The shops an AI access key can read are chosen when it is made. Make a new key instead.'
      USING ERRCODE = 'SC077';
  END IF;
  IF NOT user_may_work_in(k.made_by, NEW.shop_id) THEN
    RAISE EXCEPTION 'A key can only read shops its maker works in. Choose from those shops.'
      USING ERRCODE = 'SC077';
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.enforce_supplier_bill() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  cat record;
  paid bigint;
BEGIN
  IF TG_OP = 'INSERT' OR NEW.category_id <> OLD.category_id OR NEW.payee_id <> OLD.payee_id THEN
    SELECT pays_staff, system_key INTO cat FROM expense_categories WHERE id = NEW.category_id;
    IF cat.pays_staff OR cat.system_key IS NOT NULL THEN
      RAISE EXCEPTION 'A bill is not filed under category %, which pays staff or is the app''s own.',
        NEW.category_id USING ERRCODE = 'SC086';
    END IF;
    -- A merge repoints a bill to the name kept, which carries the tags over.
    IF TG_OP = 'INSERT' AND NOT EXISTS (
      SELECT 1 FROM payee_categories
       WHERE payee_id = NEW.payee_id AND category_id = NEW.category_id AND is_active
    ) THEN
      RAISE EXCEPTION 'Supplier % is not paid under category %.', NEW.payee_id, NEW.category_id
        USING ERRCODE = 'SC087';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    paid := bill_paid(NEW.id);
    IF paid > 0 THEN
      IF NEW.voided_at IS NOT NULL AND OLD.voided_at IS NULL THEN
        RAISE EXCEPTION 'Bill % has payments; void them first.', NEW.id USING ERRCODE = 'SC070';
      END IF;
      IF NEW.shop_id <> OLD.shop_id OR NEW.business_date > OLD.business_date THEN
        RAISE EXCEPTION 'Bill % has payments, so it stays in its shop and is not dated after them.',
          NEW.id USING ERRCODE = 'SC070';
      END IF;
      IF NEW.amount_cents < paid THEN
        RAISE EXCEPTION 'Bill % has % paid, more than %.', NEW.id, paid, NEW.amount_cents
          USING ERRCODE = 'SC070';
      END IF;
    END IF;
    IF OLD.voided_at IS NOT NULL AND NEW.voided_at IS NULL THEN
      RAISE EXCEPTION 'Bill % was voided and stays so.', NEW.id USING ERRCODE = 'SC088';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.enforce_bill_schedule() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  cat record;
BEGIN
  IF current_user = 'statcat_app' AND current_actor_role() NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Only an administrator or the owner sets up repeating bills.'
      USING ERRCODE = 'SC072';
  END IF;

  IF TG_OP = 'INSERT' OR NEW.category_id <> OLD.category_id OR NEW.payee_id <> OLD.payee_id THEN
    SELECT pays_staff, system_key INTO cat FROM expense_categories WHERE id = NEW.category_id;
    IF cat.pays_staff OR cat.system_key IS NOT NULL THEN
      RAISE EXCEPTION 'A repeating bill is not filed under category %, which pays staff or is the app''s own.',
        NEW.category_id USING ERRCODE = 'SC086';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM payee_categories
       WHERE payee_id = NEW.payee_id AND category_id = NEW.category_id AND is_active
    ) THEN
      RAISE EXCEPTION 'Payee % is not paid under category %.', NEW.payee_id, NEW.category_id
        USING ERRCODE = 'SC087';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.shop_id <> OLD.shop_id THEN
      RAISE EXCEPTION 'Repeating bill % stays in its shop.', NEW.id USING ERRCODE = 'SC089';
    END IF;
    IF (NEW.cycle <> OLD.cycle OR NEW.first_date <> OLD.first_date)
       AND (EXISTS (SELECT 1 FROM supplier_bills WHERE schedule_id = NEW.id)
            OR EXISTS (SELECT 1 FROM bill_schedule_skips WHERE schedule_id = NEW.id)) THEN
      RAISE EXCEPTION 'Repeating bill % has periods added or skipped, so how often it comes and its first date are fixed.',
        NEW.id USING ERRCODE = 'SC089';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

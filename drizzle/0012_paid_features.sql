-- Paid features: credit, loans and billed invoices need a subscription.
--
-- The owner (2026-12-03): the books are free and always work; credit, loans and
-- billed invoices (an invoice to a buyer, paid later) are paid extras. A free
-- or lapsed install keeps everything it recorded, and can still view, print,
-- pay, repay, correct, void and write it off. What it cannot do is start
-- something new: a credit sale, a cash loan, or a credit invoice. Cash
-- receipts (cash invoices) stay free.
--
-- The licence is checked by the app (lib/licence/), which verifies its
-- signature before it is ever stored: the Settings form, the daily check-in
-- and the command line all go through addLicence. So a licence in this table
-- is one this install accepted, and the database reads what it grants
-- straight from it, the same way lib/licence/state.ts does: the newest
-- licence for this install, by when it was signed, granting the entitlement
-- until its grace date. The clock is never taken to be before the signing.
--
--   SC048  Something new was recorded in a paid feature this install's
--          licence does not grant: a credit sale without `credit`, a cash
--          loan without `loans`, a credit invoice without `invoices`.
--
-- A feature switched off in Settings is refused first (SC033): the switch is
-- the owner's choice, and the licence decides whether a switched-on feature
-- may take new entries.

-- The JSON a stored licence carries, or null for anything that is not one.
CREATE FUNCTION public.licence_payload(token text) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  part text := translate(split_part(token, '.', 3), '-_', '+/');
BEGIN
  part := part || repeat('=', (4 - length(part) % 4) % 4);
  RETURN convert_from(decode(part, 'base64'), 'UTF8')::jsonb;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- Whether this install's licence grants an entitlement now: active or in
-- grace. No licence, a lapsed one, or one for another install grants nothing.
CREATE FUNCTION public.feature_licensed(entitlement text) RETURNS boolean
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  install text;
  granted jsonb;
BEGIN
  SELECT install_id::text INTO install FROM install_identity WHERE id = 1;
  SELECT l.payload INTO granted
    FROM (SELECT licence_payload(token) AS payload, received_at, id FROM licences) l
   WHERE lower(l.payload ->> 'install_id') = install
   ORDER BY (l.payload ->> 'issued_at')::timestamptz DESC, l.received_at DESC, l.id DESC
   LIMIT 1;
  IF granted IS NULL THEN
    RETURN false;
  END IF;
  RETURN coalesce(granted -> 'entitlements', '[]'::jsonb) ? entitlement
     AND greatest(now(), (granted ->> 'issued_at')::timestamptz)
         < (granted ->> 'grace_until')::timestamptz;
EXCEPTION WHEN others THEN
  RETURN false;
END;
$$;
--> statement-breakpoint
-- SC048: a new entry in a paid feature the licence does not grant. The
-- entitlement is the trigger's argument.
CREATE FUNCTION public.enforce_feature_licensed() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NOT feature_licensed(TG_ARGV[0]) THEN
    RAISE EXCEPTION 'This install''s subscription does not include %, so nothing new can be started in it. What is already recorded can still be paid, corrected and printed.', TG_ARGV[0]
      USING ERRCODE = 'SC048';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER deferred_sales_licensed BEFORE INSERT ON public.deferred_sales
  FOR EACH ROW EXECUTE FUNCTION public.enforce_feature_licensed('credit');
--> statement-breakpoint
CREATE TRIGGER cash_loans_licensed BEFORE INSERT ON public.cash_loans
  FOR EACH ROW EXECUTE FUNCTION public.enforce_feature_licensed('loans');
--> statement-breakpoint
CREATE TRIGGER invoices_licensed BEFORE INSERT ON public.invoices
  FOR EACH ROW WHEN (NEW.kind = 'credit') EXECUTE FUNCTION public.enforce_feature_licensed('invoices');

-- Sign-in limits that a stranger cannot turn against the owner.
--
-- Until now five wrong passwords locked an account for everyone, from
-- everywhere. Anyone who could reach the sign-in page could lock the owner out
-- on purpose, as often as they liked, and nothing limited how many accounts one
-- address could try.
--
-- Now there are two limits, both read from the append-only auth_events trail
-- rather than from counters on app_users, so they need no new mutable state
-- and every attempt that feeds them is already on record:
--
--   Account at an address: 5 wrong passwords for one account, from one address,
--   in 15 minutes, lock that account at that address only. The owner, signing
--   in from their own device, is not locked out by someone else's guesses.
--   Wrong current passwords on the change-password form count here too.
--
--   Address: 20 wrong passwords or unknown addresses from one address, across
--   every account, in 15 minutes, lock that address out of sign-in.
--
-- A lock ends when the oldest counted attempt leaves the 15-minute window.
-- Attempts refused while locked are recorded as 'throttled' and never counted,
-- so retrying does not extend a lock. A successful sign-in, a password being
-- set, or 'lock_cleared' (statcat user unlock) starts an account's count again;
-- nothing resets an address's count except time.
--
-- Counted: login_failure rows whose detail is 'no such user' or starts with
-- 'wrong password', as lib/auth/service.ts writes them. Other refusals (no
-- password yet, suspended, not at that shop) follow a right password or prove
-- nothing about guessing, and are not counted.
--
-- The address is the one our own proxy appended to X-Forwarded-For
-- (lib/auth/client-address.ts), so a client cannot choose it.
--
-- app_users.failed_login_count and locked_until are no longer written by sign-in.
-- They stay, unused, because columns are never dropped from a released schema.

ALTER TYPE "public"."auth_event" ADD VALUE 'throttled';--> statement-breakpoint
ALTER TYPE "public"."auth_event" ADD VALUE 'lock_cleared';--> statement-breakpoint
CREATE INDEX "auth_events_ip_time_idx" ON "auth_events" USING btree ("ip_address","occurred_at");--> statement-breakpoint
CREATE INDEX "auth_events_user_time_idx" ON "auth_events" USING btree ("user_id","occurred_at");
--> statement-breakpoint
-- The values added above cannot be used as enum literals in the transaction
-- that adds them, so these functions compare event::text.
CREATE FUNCTION public.sign_in_counted(p_event public.auth_event, p_detail text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT p_event::text = 'login_failure'
     AND (p_detail = 'no such user' OR p_detail LIKE 'wrong password%')
$$;
--> statement-breakpoint
-- When an account's count last started again.
CREATE FUNCTION public.sign_in_reset_at(p_user uuid) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT coalesce(max(occurred_at), '-infinity'::timestamptz)
    FROM auth_events
   WHERE user_id = p_user
     AND event::text IN ('login_success', 'password_set', 'lock_cleared')
$$;
--> statement-breakpoint
-- Until when an account is locked at an address, or null. An unknown address
-- (no trusted proxy entry) is one address of its own, so with no proxy trusted
-- this is the per-account lock it always was.
CREATE FUNCTION public.account_locked_until(p_user uuid, p_ip text) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT occurred_at + interval '15 minutes'
    FROM auth_events
   WHERE user_id = p_user
     AND ip_address IS NOT DISTINCT FROM p_ip
     AND sign_in_counted(event, detail)
     AND occurred_at > greatest(now() - interval '15 minutes', sign_in_reset_at(p_user))
   ORDER BY occurred_at DESC
  OFFSET 4 LIMIT 1
$$;
--> statement-breakpoint
-- Until when an address is locked out of sign-in, or null. Never for an
-- unknown address: with no trusted proxy entry every request would share one
-- key, and one guesser would lock everybody out. The per-account limit still
-- applies to those, as it always has.
CREATE FUNCTION public.address_locked_until(p_ip text) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT occurred_at + interval '15 minutes'
    FROM auth_events
   WHERE p_ip IS NOT NULL
     AND ip_address = p_ip
     AND sign_in_counted(event, detail)
     AND occurred_at > now() - interval '15 minutes'
   ORDER BY occurred_at DESC
  OFFSET 19 LIMIT 1
$$;
--> statement-breakpoint
-- Until when an account is locked at any address, for the Accounts page.
CREATE FUNCTION public.account_locked_anywhere_until(p_user uuid) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT max(account_locked_until(p_user, a.ip_address))
    FROM (SELECT DISTINCT ip_address
            FROM auth_events
           WHERE user_id = p_user
             AND occurred_at > now() - interval '15 minutes') a
$$;

-- Emailed password reset (the owner, 2026-12-05).
--
-- "Forgot your password?" on the sign-in page emails a one-time link to an
-- account's own address, when the install has mail set up. The link is the
-- same single-use setup link an administrator hands out (app_users.
-- setup_token_hash, only its hash stored), with a shorter life.
--
-- Every request is recorded as 'password_reset_requested', whether or not the
-- address has an account, and the page answers the same either way. These
-- rows are what the limits below count, so one address cannot fill someone's
-- inbox or replace their link over and over:
--
--   10 requests from one address an hour, and 3 links emailed to one account
--   an hour. Past either, the request is recorded and nothing is sent.

ALTER TYPE "public"."auth_event" ADD VALUE 'password_reset_requested';
--> statement-breakpoint
-- Whether a reset may be emailed now, for this account from this address.
-- The new enum value is compared as text: it cannot be used as a literal in
-- the transaction that adds it.
CREATE FUNCTION public.password_reset_allowed(p_user uuid, p_ip text) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT (p_ip IS NULL OR (
            SELECT count(*) FROM auth_events
             WHERE ip_address = p_ip
               AND event::text = 'password_reset_requested'
               AND occurred_at > now() - interval '1 hour') <= 10)
     AND (p_user IS NULL OR (
            SELECT count(*) FROM auth_events
             WHERE user_id = p_user
               AND event::text = 'password_reset_issued'
               AND detail LIKE 'emailed%'
               AND occurred_at > now() - interval '1 hour') < 3)
$$;

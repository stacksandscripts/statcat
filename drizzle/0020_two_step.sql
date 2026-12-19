-- Two-step sign-in (the owner, 2026-12-05).
--
-- An account can add an authenticator app: after the password, sign-in asks
-- for the six-digit code the app shows, or for one of ten one-time recovery
-- codes if the phone is lost. Which roles must have it is the application's
-- rule (lib/auth/two-step.ts); what holds whatever the application does is here.
--
--   two_step_secrets    the app's secret, one in use per account. Ended, never
--                       deleted, when replaced or turned off. The secret is
--                       redacted from the audit trail like every other secret.
--   recovery_codes      hashes only; a used code is marked, never removed.
--   sign_in_challenges  a sign-in that passed its password and waits for the
--                       second step, behind a short-lived cookie holding a
--                       token whose hash is stored. Five wrong codes end it.
--   sessions.second_step_at  when a session proved its second step.
--
--   SC053  A live session for an account with two-step sign-in that has not
--          proved its second step. Without this, any code path that opened a
--          session (a future one included) could skip the code.
--   SC054  A change to two-step records that cannot be made: a secret, a
--          confirmation or a used code is never changed back, an ended secret
--          is never resumed, and a challenge is completed or ended only once.

ALTER TYPE "public"."auth_event" ADD VALUE 'two_step_enabled';--> statement-breakpoint
ALTER TYPE "public"."auth_event" ADD VALUE 'two_step_disabled';--> statement-breakpoint
ALTER TYPE "public"."auth_event" ADD VALUE 'two_step_failure';--> statement-breakpoint
ALTER TYPE "public"."auth_event" ADD VALUE 'recovery_code_used';--> statement-breakpoint
CREATE TABLE "recovery_codes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "recovery_codes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" uuid NOT NULL,
	"secret_id" bigint NOT NULL,
	"code_hash" text NOT NULL,
	"used_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sign_in_challenges" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sign_in_challenges_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"token_hash" text NOT NULL,
	"user_id" uuid NOT NULL,
	"shop_id" bigint,
	"expires_at" timestamp with time zone NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"completed_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sign_in_challenges_failures_range" CHECK ("sign_in_challenges"."failures" between 0 and 5)
);
--> statement-breakpoint
CREATE TABLE "two_step_secrets" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "two_step_secrets_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" uuid NOT NULL,
	"secret" text NOT NULL,
	"confirmed_at" timestamp with time zone,
	"last_used_step" bigint,
	"ended_at" timestamp with time zone,
	"ended_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "two_step_secrets_secret_len" CHECK (length("two_step_secrets"."secret") between 16 and 128)
);
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "second_step_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "recovery_codes" ADD CONSTRAINT "recovery_codes_user_id_app_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_codes" ADD CONSTRAINT "recovery_codes_secret_id_two_step_secrets_id_fk" FOREIGN KEY ("secret_id") REFERENCES "public"."two_step_secrets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sign_in_challenges" ADD CONSTRAINT "sign_in_challenges_user_id_app_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sign_in_challenges" ADD CONSTRAINT "sign_in_challenges_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "two_step_secrets" ADD CONSTRAINT "two_step_secrets_user_id_app_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recovery_codes_code_hash_uq" ON "recovery_codes" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "recovery_codes_user_idx" ON "recovery_codes" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sign_in_challenges_token_hash_uq" ON "sign_in_challenges" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "two_step_secrets_open_uq" ON "two_step_secrets" USING btree ("user_id") WHERE "two_step_secrets"."ended_at" is null;
--> statement-breakpoint
CREATE TRIGGER two_step_secrets_audit AFTER INSERT OR DELETE OR UPDATE ON public.two_step_secrets FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER two_step_secrets_initial_version BEFORE INSERT ON public.two_step_secrets FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();--> statement-breakpoint
CREATE TRIGGER two_step_secrets_no_delete BEFORE DELETE ON public.two_step_secrets FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
CREATE TRIGGER two_step_secrets_version BEFORE UPDATE ON public.two_step_secrets FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();--> statement-breakpoint
CREATE TRIGGER recovery_codes_audit AFTER INSERT OR DELETE OR UPDATE ON public.recovery_codes FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER recovery_codes_initial_version BEFORE INSERT ON public.recovery_codes FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();--> statement-breakpoint
CREATE TRIGGER recovery_codes_no_delete BEFORE DELETE ON public.recovery_codes FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
CREATE TRIGGER recovery_codes_version BEFORE UPDATE ON public.recovery_codes FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();--> statement-breakpoint
CREATE TRIGGER sign_in_challenges_no_delete BEFORE DELETE ON public.sign_in_challenges FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
-- The authenticator's secret joins the other secrets kept out of the audit trail.
CREATE OR REPLACE FUNCTION public.redact_sensitive(payload jsonb) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT CASE WHEN payload IS NULL THEN NULL ELSE
    payload - 'password_hash' - 'setup_token_hash' - 'token_hash' - 'search_vector' - 'image'
            - 'code_hash' - 'secret'
  END;
$$;--> statement-breakpoint
-- True when an account has a confirmed authenticator in use.
CREATE FUNCTION public.has_two_step(p_user uuid) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM two_step_secrets
     WHERE user_id = p_user AND ended_at IS NULL AND confirmed_at IS NOT NULL
  )
$$;--> statement-breakpoint
-- SC053: a live session for an account with two-step sign-in proved it.
CREATE FUNCTION public.enforce_session_second_step() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.revoked_at IS NULL AND NEW.second_step_at IS NULL AND has_two_step(NEW.user_id) THEN
    RAISE EXCEPTION 'This account signs in with two steps; the session has not proved the second.'
      USING ERRCODE = 'SC053';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.second_step_at IS NOT NULL
     AND NEW.second_step_at IS DISTINCT FROM OLD.second_step_at THEN
    RAISE EXCEPTION 'When a session proved its second step is fixed.' USING ERRCODE = 'SC054';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER sessions_second_step BEFORE INSERT OR UPDATE OF second_step_at, user_id, revoked_at ON public.sessions FOR EACH ROW EXECUTE FUNCTION public.enforce_session_second_step();--> statement-breakpoint
-- SC054: what a secret is, and that it was confirmed or ended, never changes back.
CREATE FUNCTION public.enforce_two_step_secret() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.secret IS DISTINCT FROM OLD.secret
     OR (OLD.confirmed_at IS NOT NULL AND NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at)
     OR (OLD.ended_at IS NOT NULL AND NEW.ended_at IS DISTINCT FROM OLD.ended_at)
     OR (OLD.last_used_step IS NOT NULL
         AND (NEW.last_used_step IS NULL OR NEW.last_used_step < OLD.last_used_step)) THEN
    RAISE EXCEPTION 'That change to a two-step authenticator cannot be made.' USING ERRCODE = 'SC054';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER two_step_secrets_rules BEFORE UPDATE ON public.two_step_secrets FOR EACH ROW EXECUTE FUNCTION public.enforce_two_step_secret();--> statement-breakpoint
CREATE FUNCTION public.enforce_recovery_code() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.secret_id IS DISTINCT FROM OLD.secret_id
     OR NEW.code_hash IS DISTINCT FROM OLD.code_hash
     OR (OLD.used_at IS NOT NULL AND NEW.used_at IS DISTINCT FROM OLD.used_at) THEN
    RAISE EXCEPTION 'A recovery code is used once and never changed.' USING ERRCODE = 'SC054';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER recovery_codes_rules BEFORE UPDATE ON public.recovery_codes FOR EACH ROW EXECUTE FUNCTION public.enforce_recovery_code();--> statement-breakpoint
CREATE FUNCTION public.enforce_sign_in_challenge() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.token_hash IS DISTINCT FROM OLD.token_hash OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.shop_id IS DISTINCT FROM OLD.shop_id OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.failures < OLD.failures
     OR (OLD.completed_at IS NOT NULL AND NEW.completed_at IS DISTINCT FROM OLD.completed_at)
     OR (OLD.ended_at IS NOT NULL AND NEW.ended_at IS DISTINCT FROM OLD.ended_at)
     OR (OLD.completed_at IS NOT NULL OR OLD.ended_at IS NOT NULL)
        AND NEW.failures IS DISTINCT FROM OLD.failures THEN
    RAISE EXCEPTION 'A sign-in challenge is answered or ended once.' USING ERRCODE = 'SC054';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER sign_in_challenges_rules BEFORE UPDATE ON public.sign_in_challenges FOR EACH ROW EXECUTE FUNCTION public.enforce_sign_in_challenge();--> statement-breakpoint
-- The application signs people in and keeps its own records; it never deletes.
REVOKE DELETE, TRUNCATE ON TABLE public.two_step_secrets, public.recovery_codes, public.sign_in_challenges FROM statcat_app;--> statement-breakpoint
-- A wrong second-step code counts toward the sign-in limits (migration 0019)
-- like a wrong password. Without this, someone who has the password could
-- sign in over and over, five codes a time, until one landed.
CREATE OR REPLACE FUNCTION public.sign_in_counted(p_event public.auth_event, p_detail text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT p_event::text = 'login_failure'
     AND (p_detail = 'no such user' OR p_detail LIKE 'wrong password%' OR p_detail = 'wrong code')
$$;

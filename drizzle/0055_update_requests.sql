-- Updating from Settings (2026-12-26): the owner presses Update in Statcat and
-- the install machine carries it out, so nobody needs a terminal for an
-- ordinary release.
--
--   release_checks.can_update  whether the machine was running the updater
--                              (statcat-updater.service) when it checked, so
--                              the button shows only where it will work.
--   update_requests            one row per update asked for in the app. The app
--                              adds it and can change nothing after that;
--                              ops/updater, on the machine, runs ops/update
--                              and writes how it went. Never deleted.
--
-- The app never names what is installed: a request is taken only for the
-- release the machine itself last found, and the machine checks that release's
-- signature before using it.
--
--   SC095  Updating is the owner's: only the owner asks, in their own name.
--   SC096  An update that cannot be asked for or changed: the machine is not
--          set up to update from the app, the release is not the newest one it
--          found or not newer than the one running, or the request is over.

CREATE TABLE "update_requests" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "update_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"requested_by" uuid NOT NULL,
	"from_version" text NOT NULL,
	"target_version" text NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"stage" text,
	"outcome" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "update_requests_status_valid" CHECK ("update_requests"."status" in ('requested', 'running', 'done', 'failed', 'expired')),
	CONSTRAINT "update_requests_versions_valid" CHECK ("update_requests"."from_version" ~ '^v[0-9]+\.[0-9]+\.[0-9]+$' and "update_requests"."target_version" ~ '^v[0-9]+\.[0-9]+\.[0-9]+$'),
	CONSTRAINT "update_requests_stage_valid" CHECK (("update_requests"."stage" is null or "update_requests"."stage" in ('downloading', 'backing_up', 'installing')) and ("update_requests"."stage" is null) = ("update_requests"."started_at" is null) and ("update_requests"."status" not in ('running', 'done', 'failed') or "update_requests"."started_at" is not null)),
	CONSTRAINT "update_requests_outcome_valid" CHECK (("update_requests"."status" = 'failed') = ("update_requests"."outcome" is not null) and ("update_requests"."outcome" is null or "update_requests"."outcome" in ('download', 'manual_step', 'backup', 'unchanged', 'rolled_back', 'needs_attention', 'interrupted'))),
	CONSTRAINT "update_requests_finished_when_over" CHECK (("update_requests"."status" in ('done', 'failed', 'expired')) = ("update_requests"."finished_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "release_checks" ADD COLUMN "can_update" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "update_requests" ADD CONSTRAINT "update_requests_requested_by_app_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "update_requests_open_uq" ON "update_requests" USING btree ((true)) WHERE "update_requests"."status" in ('requested', 'running');--> statement-breakpoint
CREATE FUNCTION public.prepare_update_request() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  latest text;
  ready boolean;
BEGIN
  IF current_user = 'statcat_app'
     AND (NOT actor_is_owner() OR NEW.requested_by IS DISTINCT FROM current_actor_id()) THEN
    RAISE EXCEPTION 'Only the owner can update Statcat.' USING ERRCODE = 'SC095';
  END IF;
  SELECT latest_version, can_update INTO latest, ready
    FROM release_checks WHERE status = 'ok' ORDER BY checked_at DESC, id DESC LIMIT 1;
  IF NOT coalesce(ready, false) THEN
    RAISE EXCEPTION 'This machine is not set up to update from Settings.' USING ERRCODE = 'SC096';
  END IF;
  IF NEW.target_version IS DISTINCT FROM latest THEN
    RAISE EXCEPTION 'Release % is not the newest one this machine found.', NEW.target_version
      USING ERRCODE = 'SC096';
  END IF;
  -- Compared as numbers: v0.10.0 is newer than v0.9.0.
  IF string_to_array(ltrim(NEW.target_version, 'v'), '.')::int[]
     <= string_to_array(ltrim(NEW.from_version, 'v'), '.')::int[] THEN
    RAISE EXCEPTION 'Release % is not newer than %.', NEW.target_version, NEW.from_version
      USING ERRCODE = 'SC096';
  END IF;
  -- How it went is the machine's to say.
  NEW.requested_at := now();
  NEW.status := 'requested';
  NEW.stage := NULL;
  NEW.outcome := NULL;
  NEW.started_at := NULL;
  NEW.finished_at := NULL;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.enforce_update_request() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.requested_at IS DISTINCT FROM OLD.requested_at
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.from_version IS DISTINCT FROM OLD.from_version
     OR NEW.target_version IS DISTINCT FROM OLD.target_version THEN
    RAISE EXCEPTION 'What an update request asked for never changes.' USING ERRCODE = 'SC096';
  END IF;
  IF OLD.finished_at IS NOT NULL THEN
    RAISE EXCEPTION 'Update request % is over and stays as it is.', OLD.id USING ERRCODE = 'SC096';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER update_requests_prepare BEFORE INSERT ON public.update_requests FOR EACH ROW EXECUTE FUNCTION public.prepare_update_request();--> statement-breakpoint
CREATE TRIGGER update_requests_rules BEFORE UPDATE ON public.update_requests FOR EACH ROW EXECUTE FUNCTION public.enforce_update_request();--> statement-breakpoint
CREATE TRIGGER update_requests_audit AFTER INSERT OR DELETE OR UPDATE ON public.update_requests FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER update_requests_no_delete BEFORE DELETE ON public.update_requests FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
-- The app asks, and only asks: the baseline's default privileges would let it
-- change a request too, and claim an update that never ran.
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.update_requests FROM statcat_app;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.update_requests TO statcat_app;

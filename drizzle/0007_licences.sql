CREATE TABLE "install_identity" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"install_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "install_identity_single_row" CHECK ("install_identity"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "licences" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "licences_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text NOT NULL,
	"token" text NOT NULL,
	CONSTRAINT "licences_source_valid" CHECK ("licences"."source" in ('check-in', 'settings', 'command')),
	CONSTRAINT "licences_token_shape" CHECK ("licences"."token" ~ '^statcat-licence\.v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$' and length("licences"."token") <= 8192)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "licences_token_uq" ON "licences" USING btree (md5("token"));--> statement-breakpoint
CREATE INDEX "licences_received_idx" ON "licences" USING btree ("received_at");--> statement-breakpoint
-- Licensing (lib/licence/). Neither table ever changes a row once written:
-- install_identity is made here, once, and a licence is kept as received.
-- Their history is the record of what this install was allowed, and when.
CREATE FUNCTION public.refuse_row_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  RAISE EXCEPTION '% rows are never changed or removed', TG_TABLE_NAME
    USING ERRCODE = 'object_not_in_prerequisite_state';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER install_identity_fixed BEFORE UPDATE OR DELETE ON public.install_identity
  FOR EACH ROW EXECUTE FUNCTION public.refuse_row_change();
--> statement-breakpoint
CREATE TRIGGER install_identity_truncate BEFORE TRUNCATE ON public.install_identity
  FOR EACH STATEMENT EXECUTE FUNCTION public.refuse_row_change();
--> statement-breakpoint
CREATE TRIGGER licences_fixed BEFORE UPDATE OR DELETE ON public.licences
  FOR EACH ROW EXECUTE FUNCTION public.refuse_row_change();
--> statement-breakpoint
CREATE TRIGGER install_identity_audit AFTER INSERT ON public.install_identity
  FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
CREATE TRIGGER licences_audit AFTER INSERT ON public.licences
  FOR EACH ROW EXECUTE FUNCTION public.record_audit();
--> statement-breakpoint
-- Every install gets its id here, including one upgraded from an earlier
-- release. A restore brings it back with the books. A new install enrols with
-- the licence service before its database exists, so ops/install chooses the
-- id first and passes it in as the setting statcat.install_id; without it the
-- id is random. A malformed setting fails the migration rather than guess.
INSERT INTO public.install_identity (id, install_id)
VALUES (1, coalesce(nullif(current_setting('statcat.install_id', true), '')::uuid, gen_random_uuid()));
--> statement-breakpoint
-- The baseline's default privileges give the app INSERT and UPDATE on every
-- new table. It reads its identity and never writes it; it adds a licence the
-- owner pastes in Settings, and never alters one.
REVOKE INSERT, UPDATE, DELETE ON TABLE public.install_identity FROM statcat_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE public.licences FROM statcat_app;
--> statement-breakpoint
GRANT SELECT ON TABLE public.install_identity TO statcat_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.licences TO statcat_app;

CREATE TABLE "release_checks" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "release_checks_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"current_version" text NOT NULL,
	"latest_version" text,
	"status" text NOT NULL,
	"detail" text,
	CONSTRAINT "release_checks_status_valid" CHECK ("release_checks"."status" in ('ok', 'failed')),
	CONSTRAINT "release_checks_versions_valid" CHECK ("release_checks"."current_version" ~ '^v[0-9]+\.[0-9]+\.[0-9]+$' and ("release_checks"."latest_version" is null or "release_checks"."latest_version" ~ '^v[0-9]+\.[0-9]+\.[0-9]+$')),
	CONSTRAINT "release_checks_latest_when_ok" CHECK (("release_checks"."status" = 'ok') = ("release_checks"."latest_version" is not null))
);
--> statement-breakpoint
CREATE INDEX "release_checks_checked_idx" ON "release_checks" USING btree ("checked_at");--> statement-breakpoint
-- Written only by ops/update-check as the owner role. The baseline's default
-- privileges grant the application INSERT and UPDATE on every new table, so
-- they are taken back here: the app must never claim an update check it did
-- not see, just as with backup_runs.
REVOKE INSERT, UPDATE, DELETE ON TABLE "release_checks" FROM statcat_app;
--> statement-breakpoint
GRANT SELECT ON TABLE "release_checks" TO statcat_app;

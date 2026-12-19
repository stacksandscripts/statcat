-- Storage use (2026-12-18): how much space the install uses, for the Backups
-- page and the "disk nearly full" email.
--
--   storage_samples  one row per measurement, written on the install machine
--                    by the ops scripts as the owner role: the database and
--                    the system disk daily (ops/backup/storage.sh), Backblaze
--                    after each backup (backup.sh), the backup drive after
--                    each snapshot (snapshot.sh). Never trimmed: four rows a
--                    day at most, a few hundred kilobytes a decade.
--   storage_low      the one rule for "nearly full", shared by the email and
--                    the page so they cannot disagree: under 15% free, or
--                    under 5 GiB beyond the room the next job needs (a full
--                    copy of the database for the weekly restore test, or the
--                    next snapshot on the backup drive).

CREATE TABLE "storage_samples" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "storage_samples_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"taken_at" timestamp with time zone DEFAULT now() NOT NULL,
	"place" text NOT NULL,
	"used_bytes" bigint NOT NULL,
	"total_bytes" bigint,
	"free_bytes" bigint,
	CONSTRAINT "storage_samples_place_valid" CHECK ("storage_samples"."place" in ('database', 'system_disk', 'backblaze', 'backup_drive')),
	CONSTRAINT "storage_samples_bytes_valid" CHECK ("storage_samples"."used_bytes" >= 0 and ("storage_samples"."total_bytes" is null or "storage_samples"."total_bytes" > 0) and ("storage_samples"."free_bytes" is null or ("storage_samples"."free_bytes" >= 0 and "storage_samples"."free_bytes" <= "storage_samples"."total_bytes"))),
	CONSTRAINT "storage_samples_disk_has_capacity" CHECK (("storage_samples"."place" in ('system_disk', 'backup_drive')) = ("storage_samples"."total_bytes" is not null and "storage_samples"."free_bytes" is not null))
);
--> statement-breakpoint
CREATE INDEX "storage_samples_place_taken_idx" ON "storage_samples" USING btree ("place","taken_at");
--> statement-breakpoint
-- Written only by the ops scripts. The baseline's default privileges grant the
-- application INSERT and UPDATE on every new table, so they are taken back
-- here, as for backup_runs: the app must never report room that is not there.
REVOKE INSERT, UPDATE, DELETE ON TABLE "storage_samples" FROM statcat_app;
--> statement-breakpoint
GRANT SELECT ON TABLE "storage_samples" TO statcat_app;
--> statement-breakpoint
CREATE FUNCTION public.storage_low(p_total bigint, p_free bigint, p_needed bigint)
    RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT p_free::numeric < p_total::numeric * 0.15
      OR p_free < coalesce(p_needed, 0) + 5368709120;
$$;

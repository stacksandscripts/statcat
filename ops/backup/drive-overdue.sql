-- When the backup drive last took a snapshot, if that was too long ago.
--
-- Empty when a verified snapshot exists from the last eight days; otherwise
-- 'never', or the date of the last one. Read by drive-reminder.sh, and tested
-- in tests/integration/backup-drive.test.ts. Eight days rather than seven so a
-- drive plugged in a little later on a Monday than the week before is not late.
SELECT CASE
         WHEN last IS NULL THEN 'never'
         WHEN last < now() - interval '8 days' THEN to_char(last AT TIME ZONE 'UTC', 'YYYY-MM-DD')
         ELSE ''
       END
  FROM (SELECT max(finished_at) AS last
          FROM backup_runs
         WHERE repo = 1 AND kind = 'snapshot' AND status = 'succeeded') AS drive;

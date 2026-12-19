-- Pay kinds and pay periods, for the Pay page's due list (the owner, 2026-12-05).
--
-- A salary expense can now say what kind of pay it was (regular pay or a
-- bonus) and the days it was for. Both are optional: salary recorded before
-- this, or from the expense forms, has neither and counts as regular pay for
-- the day it was recorded. The Pay page reads the last day a person's
-- regular pay covered to say who is due next. Nothing is backfilled.
--
-- Only an expense that names a staff member may carry them, a period has
-- both its days, and it does not end before it starts.

ALTER TABLE "expenses" ADD COLUMN "pay_kind" text;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "pay_period_start" date;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "pay_period_end" date;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_pay_kind" CHECK ("expenses"."pay_kind" in ('regular', 'bonus'));--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_pay_needs_staff" CHECK ("expenses"."staff_id" is not null or ("expenses"."pay_kind" is null and "expenses"."pay_period_start" is null and "expenses"."pay_period_end" is null));--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_pay_period" CHECK (("expenses"."pay_period_start" is null) = ("expenses"."pay_period_end" is null) and "expenses"."pay_period_end" >= "expenses"."pay_period_start");

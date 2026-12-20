-- Other income that counts as revenue (testing Statcat as six business
-- types, the owner's choice of 2026-12-19).
--
-- Money in (migration 0044) was never revenue: owner's capital, borrowing,
-- a supplier's refund, anything else that is not a sale. A landlord's rent
-- received, a booking fee or a commission earned is income, though, and
-- belongs in revenue. Money in gains the kind 'income' for it.
--
--   other_income   one row per amount of other income: loan interest
--                  received (loan_interest_received, migration 0031) and
--                  standing money in of kind 'income'. The day, Reports and
--                  profit and loss read their "Other income" from it, where
--                  they read loan interest alone before.
--
-- Entries of kind 'income' follow money in's own rules (SC090): fixed once
-- recorded, voided with a reason, no supplier or category.
ALTER TABLE "money_in" DROP CONSTRAINT "money_in_kind";--> statement-breakpoint
ALTER TABLE "money_in" ADD CONSTRAINT "money_in_kind" CHECK ("money_in"."kind" in ('capital', 'borrowed', 'refund', 'other', 'income'));
--> statement-breakpoint
CREATE VIEW public.other_income AS
 SELECT shop_id, business_date, amount_cents::bigint AS amount_cents, 'interest'::text AS source
   FROM public.loan_interest_received
 UNION ALL
 SELECT shop_id, business_date, amount_cents::bigint, 'income'::text
   FROM public.money_in
  WHERE kind = 'income' AND voided_at IS NULL;
--> statement-breakpoint
GRANT SELECT ON TABLE public.other_income TO statcat_app;

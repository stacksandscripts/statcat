-- Charge lines on invoices (the owner, 2026-12-03): delivery, a service, a fee,
-- anything billed that is not stock.
--
-- A charge is a line of its invoice like any other, in bulk_sales (cash) or
-- deferred_sales (credit), so it is taxed, owed, paid, voided, closed with
-- its period and counted as revenue exactly as goods are. It has a label
-- (charge_label, 1 to 80 characters) in place of a product: no product,
-- brand, name, size, variant, weight or cost (the *_charge checks), and only
-- on an invoice. The triggers that copy a product's details and keep its
-- stock pass a charge by; a line never turns from a charge into goods or back
-- (enforce_fixed_links, SC036).

ALTER TABLE "bulk_sales" DROP CONSTRAINT "bulk_sales_by_weight";--> statement-breakpoint
ALTER TABLE "deferred_sales" DROP CONSTRAINT "deferred_sales_by_weight";--> statement-breakpoint
ALTER TABLE "bulk_sales" ALTER COLUMN "product_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "bulk_sales" ALTER COLUMN "brand_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "bulk_sales" ALTER COLUMN "variety_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "bulk_sales" ALTER COLUMN "size_label" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "bulk_sales" ALTER COLUMN "size_amount" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "deferred_sales" ALTER COLUMN "brand_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "deferred_sales" ALTER COLUMN "variety_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "deferred_sales" ALTER COLUMN "product_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "deferred_sales" ALTER COLUMN "size_label" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "deferred_sales" ALTER COLUMN "size_amount" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD COLUMN "charge_label" text;--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD COLUMN "charge_label" text;--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD CONSTRAINT "bulk_sales_charge" CHECK (("bulk_sales"."charge_label" is null and "bulk_sales"."product_id" is not null and "bulk_sales"."brand_id" is not null and "bulk_sales"."variety_id" is not null and "bulk_sales"."size_label" is not null and "bulk_sales"."size_amount" is not null) or ("bulk_sales"."charge_label" is not null and "bulk_sales"."charge_label" = btrim("bulk_sales"."charge_label") and length("bulk_sales"."charge_label") between 1 and 80 and "bulk_sales"."invoice_id" is not null and "bulk_sales"."product_id" is null and "bulk_sales"."brand_id" is null and "bulk_sales"."variety_id" is null and "bulk_sales"."variant_id" is null and "bulk_sales"."size_id" is null and "bulk_sales"."size_label" is null and "bulk_sales"."size_amount" is null and "bulk_sales"."price_unit" is null and "bulk_sales"."price_per_unit_cents" is null and "bulk_sales"."unit_cost_cents" is null));--> statement-breakpoint
ALTER TABLE "bulk_sales" ADD CONSTRAINT "bulk_sales_by_weight" CHECK ("bulk_sales"."charge_label" is not null or (("bulk_sales"."size_id" is not null and "bulk_sales"."price_unit" is null and "bulk_sales"."price_per_unit_cents" is null) or ("bulk_sales"."size_id" is null and "bulk_sales"."quantity" = 1 and "bulk_sales"."price_unit" is not null and "bulk_sales"."price_unit" in ('g', 'kg', 'oz', 'lb') and "bulk_sales"."price_per_unit_cents" is not null and "bulk_sales"."price_per_unit_cents" >= 0)));--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD CONSTRAINT "deferred_sales_charge" CHECK (("deferred_sales"."charge_label" is null and "deferred_sales"."product_id" is not null and "deferred_sales"."brand_id" is not null and "deferred_sales"."variety_id" is not null and "deferred_sales"."size_label" is not null and "deferred_sales"."size_amount" is not null) or ("deferred_sales"."charge_label" is not null and "deferred_sales"."charge_label" = btrim("deferred_sales"."charge_label") and length("deferred_sales"."charge_label") between 1 and 80 and "deferred_sales"."invoice_id" is not null and "deferred_sales"."product_id" is null and "deferred_sales"."brand_id" is null and "deferred_sales"."variety_id" is null and "deferred_sales"."variant_id" is null and "deferred_sales"."size_id" is null and "deferred_sales"."size_label" is null and "deferred_sales"."size_amount" is null and "deferred_sales"."price_unit" is null and "deferred_sales"."price_per_unit_cents" is null and "deferred_sales"."unit_cost_cents" is null));--> statement-breakpoint
ALTER TABLE "deferred_sales" ADD CONSTRAINT "deferred_sales_by_weight" CHECK ("deferred_sales"."charge_label" is not null or (("deferred_sales"."size_id" is not null and "deferred_sales"."price_unit" is null and "deferred_sales"."price_per_unit_cents" is null) or ("deferred_sales"."size_id" is null and "deferred_sales"."quantity" = 1 and "deferred_sales"."price_unit" is not null and "deferred_sales"."price_unit" in ('g', 'kg', 'oz', 'lb') and "deferred_sales"."price_per_unit_cents" is not null and "deferred_sales"."price_per_unit_cents" > 0)));--> statement-breakpoint
DROP TRIGGER bulk_sales_follow_product ON public.bulk_sales;--> statement-breakpoint
CREATE TRIGGER bulk_sales_follow_product BEFORE INSERT OR UPDATE ON public.bulk_sales FOR EACH ROW WHEN (NEW.charge_label IS NULL) EXECUTE FUNCTION public.sale_follows_product();--> statement-breakpoint
DROP TRIGGER deferred_sales_follow_product ON public.deferred_sales;--> statement-breakpoint
CREATE TRIGGER deferred_sales_follow_product BEFORE INSERT OR UPDATE ON public.deferred_sales FOR EACH ROW WHEN (NEW.charge_label IS NULL) EXECUTE FUNCTION public.sale_follows_product();--> statement-breakpoint
DROP TRIGGER bulk_sales_follow_variant ON public.bulk_sales;--> statement-breakpoint
CREATE TRIGGER bulk_sales_follow_variant BEFORE INSERT OR UPDATE ON public.bulk_sales FOR EACH ROW WHEN (NEW.charge_label IS NULL) EXECUTE FUNCTION public.line_follows_variant();--> statement-breakpoint
DROP TRIGGER deferred_sales_follow_variant ON public.deferred_sales;--> statement-breakpoint
CREATE TRIGGER deferred_sales_follow_variant BEFORE INSERT OR UPDATE ON public.deferred_sales FOR EACH ROW WHEN (NEW.charge_label IS NULL) EXECUTE FUNCTION public.line_follows_variant();--> statement-breakpoint
DROP TRIGGER bulk_sales_stock ON public.bulk_sales;--> statement-breakpoint
CREATE TRIGGER bulk_sales_stock AFTER INSERT OR UPDATE ON public.bulk_sales FOR EACH ROW WHEN (NEW.charge_label IS NULL) EXECUTE FUNCTION public.enforce_product_stock();--> statement-breakpoint
DROP TRIGGER deferred_sales_stock ON public.deferred_sales;--> statement-breakpoint
CREATE TRIGGER deferred_sales_stock AFTER INSERT OR UPDATE ON public.deferred_sales FOR EACH ROW WHEN (NEW.charge_label IS NULL) EXECUTE FUNCTION public.enforce_product_stock();--> statement-breakpoint
DROP TRIGGER bulk_sales_links_fixed ON public.bulk_sales;--> statement-breakpoint
CREATE TRIGGER bulk_sales_links_fixed BEFORE UPDATE OF shop_id, charge_label ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_fixed_links('shop_id', 'charge_label');--> statement-breakpoint
DROP TRIGGER deferred_sales_links_fixed ON public.deferred_sales;--> statement-breakpoint
CREATE TRIGGER deferred_sales_links_fixed BEFORE UPDATE OF shop_id, charge_label ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_fixed_links('shop_id', 'charge_label');

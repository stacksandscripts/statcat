-- Profit and loss (the owner, 2026-12-06).
--
-- Cost of goods sold is worked out the way a small shop's accountant does
-- it, because counter takings are one amount a day with no items to cost:
--
--   stock at the start + stock bought - stock at the end
--
--   buys_stock           an expense category whose expenses bought stock to
--                        sell, such as "Stock purchases". Profit and loss
--                        counts them as stock bought, not as running costs.
--                        The owner sets it and may change it at any time: it
--                        moves no money, only where past expenses are shown.
--   dated_stock_effects  stock_effects with the day each change happened, so
--                        stock can be valued as it stood on any day.
--
--   SC069  Only the owner says which categories buy stock, and a category
--          that pays staff, or that the app files into itself, cannot.

ALTER TABLE "expense_categories" ADD COLUMN "buys_stock" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_stock_not_pay" CHECK (not ("expense_categories"."buys_stock" and ("expense_categories"."pays_staff" or "expense_categories"."system_key" is not null)));
--> statement-breakpoint
CREATE FUNCTION public.enforce_category_stock() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT NEW.buys_stock THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.buys_stock = OLD.buys_stock AND NEW.pays_staff = OLD.pays_staff THEN
    RETURN NEW;
  END IF;

  IF (TG_OP = 'INSERT' OR NEW.buys_stock <> OLD.buys_stock)
     AND current_user = 'statcat_app' AND NOT actor_is_owner() THEN
    RAISE EXCEPTION 'Only the owner says which categories buy stock.'
      USING ERRCODE = 'SC069';
  END IF;

  IF NEW.buys_stock AND NEW.pays_staff THEN
    RAISE EXCEPTION 'Category % pays staff, so it cannot also buy stock.', NEW.id
      USING ERRCODE = 'SC069';
  END IF;

  IF NEW.buys_stock AND NEW.system_key IS NOT NULL THEN
    RAISE EXCEPTION 'Category % is one the app files into itself, and cannot buy stock.', NEW.id
      USING ERRCODE = 'SC069';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER expense_categories_stock BEFORE INSERT OR UPDATE ON public.expense_categories FOR EACH ROW EXECUTE FUNCTION public.enforce_category_stock();
--> statement-breakpoint
-- What each row did to each shop's stock, and on which day. The same rows as
-- stock_effects, so a total over every day is the shop's stock now.
CREATE VIEW public.dated_stock_effects AS
 SELECT shop_id, product_id, variant_id, business_date,
        CASE WHEN kind = 'transfer' THEN -amount ELSE amount END AS amount
   FROM public.stock_movements WHERE voided_at IS NULL
 UNION ALL
 SELECT to_shop_id, product_id, variant_id, business_date, amount
   FROM public.stock_movements WHERE kind = 'transfer' AND voided_at IS NULL
 UNION ALL
 SELECT shop_id, product_id, variant_id, business_date, -(size_amount * quantity)
   FROM public.bulk_sales WHERE voided_at IS NULL
 UNION ALL
 SELECT shop_id, product_id, variant_id, business_date, -(size_amount * quantity)
   FROM public.deferred_sales WHERE voided_at IS NULL;
--> statement-breakpoint
GRANT SELECT ON TABLE public.dated_stock_effects TO statcat_app;

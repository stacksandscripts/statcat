-- A shop that still holds stock is not retired (the owner, 2026-12-03).
--
-- Stock is kept per shop (migration 0010) and a retired shop takes no new
-- entries (SC027), so stock left in one could not be moved out, sold or
-- counted down, and would go on counting in every product's total.
--
--   SC049  A shop with stock on hand cannot be retired: move it to another
--          shop or count it down first. A shop below zero of a product
--          (sold before stock was kept per shop) holds none of it.

CREATE FUNCTION public.enforce_shop_retire_stock() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF OLD.retired_at IS NOT NULL OR NEW.retired_at IS NULL THEN
    RETURN NEW;
  END IF;
  -- Every stock entry and sale holds a share of its shop's row
  -- (enforce_shop_trading, enforce_stock_transfer), so this waits for any
  -- still being written and then counts them.
  PERFORM 1 FROM shops WHERE id = NEW.id FOR NO KEY UPDATE;
  IF EXISTS (SELECT 1 FROM shop_stock WHERE shop_id = NEW.id AND on_hand > 0) THEN
    RAISE EXCEPTION 'Shop % still holds stock, so it cannot be retired.', NEW.id
      USING ERRCODE = 'SC049';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER shops_retire_stock BEFORE UPDATE OF retired_at ON public.shops FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_retire_stock();

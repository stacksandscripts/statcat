-- Money out that is not a cost of the business (the accounting review,
-- 2026-12-18).
--
-- Until now every payment out was an expense, and every expense lowered
-- profit: what the owner drew, tax paid over, a loan repaid and equipment
-- bought all read as running costs.
--
--   outside_profit  an expense category whose expenses are money out but not
--                   a cost, such as "Owner drawings". They stay in the
--                   expenses, on the day and in Reports, as money that went
--                   out. Profit and loss leaves them out of the costs and
--                   lists them under the result. The owner sets it and may
--                   change it at any time: it moves no money, only where
--                   past expenses are shown.
--
--   SC085  Only the owner says which categories are not a cost, and a
--          category that buys stock, pays staff, or that the app files into
--          itself, cannot be one.

ALTER TABLE "expense_categories" ADD COLUMN "outside_profit" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_outside_profit_alone" CHECK (not ("expense_categories"."outside_profit" and ("expense_categories"."buys_stock" or "expense_categories"."pays_staff" or "expense_categories"."system_key" is not null)));
--> statement-breakpoint
CREATE FUNCTION public.enforce_category_outside_profit() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT NEW.outside_profit THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.outside_profit = OLD.outside_profit
        AND NEW.buys_stock = OLD.buys_stock
        AND NEW.pays_staff = OLD.pays_staff THEN
    RETURN NEW;
  END IF;

  IF (TG_OP = 'INSERT' OR NEW.outside_profit <> OLD.outside_profit)
     AND current_user = 'statcat_app' AND NOT actor_is_owner() THEN
    RAISE EXCEPTION 'Only the owner says which categories are not a cost of the business.'
      USING ERRCODE = 'SC085';
  END IF;

  IF NEW.outside_profit AND NEW.buys_stock THEN
    RAISE EXCEPTION 'Category % buys stock, so it is a cost of the business.', NEW.id
      USING ERRCODE = 'SC085';
  END IF;

  IF NEW.outside_profit AND NEW.pays_staff THEN
    RAISE EXCEPTION 'Category % pays staff, so it is a cost of the business.', NEW.id
      USING ERRCODE = 'SC085';
  END IF;

  IF NEW.outside_profit AND NEW.system_key IS NOT NULL THEN
    RAISE EXCEPTION 'Category % is one the app files into itself, and stays a cost.', NEW.id
      USING ERRCODE = 'SC085';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER expense_categories_outside_profit BEFORE INSERT OR UPDATE ON public.expense_categories FOR EACH ROW EXECUTE FUNCTION public.enforce_category_outside_profit();

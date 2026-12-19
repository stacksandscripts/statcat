-- Which expense categories pay staff is the owner's to set, in the app.
--
-- An expense in a category with pays_staff names the person paid, and who was
-- paid what is then the owner's alone to see (SC014, SC015, SC018). The flag
-- could only be set from the install machine, with `npm run category`, so a
-- business set up in the browser had no way to record salary as salary: its
-- wages were filed against a payee, in front of every account.
--
-- First-run setup and the Lists page now set it. These rules keep it honest:
--
--   SC055  Only the owner says which categories pay staff, on a new category
--          or an existing one. From the install machine (any role but the
--          app's) it stays possible, as before.
--   SC056  The flag is fixed once the category is in use. An expense filed
--          under it names a person or a payee, and switching the flag would
--          leave every one of them naming the wrong kind. A category that
--          payees are still tagged with cannot start paying staff either:
--          the tags are switched off first. And the category the app files
--          bad debts into never pays staff.
--
-- The change takes a lock that expense inserts wait on, so an expense cannot
-- be filed under the category while its flag is changing.

CREATE FUNCTION public.enforce_category_pay() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT NEW.pays_staff THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.pays_staff = OLD.pays_staff THEN
    RETURN NEW;
  END IF;

  IF current_user = 'statcat_app' AND NOT actor_is_owner() THEN
    RAISE EXCEPTION 'Only the owner says which categories pay staff.'
      USING ERRCODE = 'SC055';
  END IF;

  IF NEW.pays_staff AND NEW.system_key IS NOT NULL THEN
    RAISE EXCEPTION 'Category % is one the app files into itself, and cannot pay staff.', NEW.id
      USING ERRCODE = 'SC056';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    LOCK TABLE expenses IN SHARE ROW EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM expenses WHERE category_id = NEW.id) THEN
      RAISE EXCEPTION 'Category % already has expenses, so whether it pays staff is fixed.', NEW.id
        USING ERRCODE = 'SC056';
    END IF;
    IF NEW.pays_staff AND EXISTS (
      SELECT 1 FROM payee_categories WHERE category_id = NEW.id AND is_active
    ) THEN
      RAISE EXCEPTION 'Category % still has payees tagged with it, and salary names staff.', NEW.id
        USING ERRCODE = 'SC056';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER expense_categories_pay BEFORE INSERT OR UPDATE ON public.expense_categories FOR EACH ROW EXECUTE FUNCTION public.enforce_category_pay();

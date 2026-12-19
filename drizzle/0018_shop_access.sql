-- Staff kept to their own shops (the owner, 2026-12-04).
--
-- Some businesses run several shops with different people in each, and want
-- each person to see and work in their own shop or shops only. The owner
-- works in every shop. Anyone else, administrators included, works in the
-- shops the owner gives them (user_shops), or in every shop, including ones
-- added later, when the owner says so (app_users.all_shops).
--
-- Every page reads only the session's shop, so a session that can only sit in
-- a shop its account works in keeps a person out of every other shop's books.
-- Writes are checked on every table that holds a shop's entries, so a form
-- posted by hand cannot reach another shop either.
--
--   SC050  An entry, correction or void in a shop the acting account does not
--          work in. Checked on the shop the row is in and, for an update, the
--          shop it was in. A stock transfer may go to any trading shop: only
--          the shop it leaves is checked.
--   SC051  A session in a shop its account does not work in.
--   SC052  A change to someone's shops that cannot be made: the owner always
--          works in every shop, and only shops that exist can be given.
--
-- Accounts that already exist keep working in every shop (the column's
-- default), so nothing changes on upgrade until the owner narrows someone, and
-- so do accounts made from the command line unless given shops there. An
-- account added on the Accounts page (admin_create_user) starts in no shop and
-- is given its shops in the same transaction. Access is ended, never deleted, so who could work
-- where, and when, stays on record, and the audit trigger records each change.

CREATE TABLE "user_shops" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "user_shops_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" uuid NOT NULL,
	"shop_id" bigint NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"granted_by" uuid,
	"ended_at" timestamp with time zone,
	"ended_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_shops_ended_after_granted" CHECK ("user_shops"."ended_at" is null or "user_shops"."ended_at" >= "user_shops"."granted_at")
);
--> statement-breakpoint
ALTER TABLE "app_users" ADD COLUMN "all_shops" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "user_shops" ADD CONSTRAINT "user_shops_user_id_app_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_shops" ADD CONSTRAINT "user_shops_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_shops" ADD CONSTRAINT "user_shops_granted_by_app_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_shops" ADD CONSTRAINT "user_shops_ended_by_app_users_id_fk" FOREIGN KEY ("ended_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_shops_open_uq" ON "user_shops" USING btree ("user_id","shop_id") WHERE "user_shops"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "user_shops_shop_idx" ON "user_shops" USING btree ("shop_id");
--> statement-breakpoint
-- Whether an account works in a shop: the owner always, an account given
-- every shop, or one given this shop and not since had it taken away.
CREATE FUNCTION public.user_may_work_in(p_user uuid, p_shop bigint) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT coalesce((SELECT role = 'owner' OR all_shops FROM app_users WHERE id = p_user), false)
      OR EXISTS (SELECT 1 FROM user_shops
                  WHERE user_id = p_user AND shop_id = p_shop AND ended_at IS NULL);
$$;
--> statement-breakpoint
-- Whether the account acting in this transaction may work in a shop. The
-- schema owner's own connection (migrations, npm run shop, npm run user,
-- test fixtures) names no actor and is allowed, as it is for shops (SC029).
-- A transaction of the app's that names no actor works nowhere.
CREATE FUNCTION public.actor_may_work_in(p_shop bigint) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT current_user <> 'statcat_app'
      OR actor_is_owner()
      OR (current_actor_id() IS NOT NULL AND user_may_work_in(current_actor_id(), p_shop));
$$;
--> statement-breakpoint
-- SC050: an entry, a correction or a void in a shop the actor does not work
-- in. An update is checked against the shop the row was in as well as the one
-- it is in, so a row cannot be moved out of, or into, someone else's shop.
CREATE FUNCTION public.enforce_shop_access() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NOT actor_may_work_in(NEW.shop_id) THEN
    RAISE EXCEPTION 'You do not work at shop %, so nothing was saved there (%).', NEW.shop_id, TG_TABLE_NAME
      USING ERRCODE = 'SC050';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.shop_id IS DISTINCT FROM NEW.shop_id
     AND NOT actor_may_work_in(OLD.shop_id) THEN
    RAISE EXCEPTION 'You do not work at shop %, so nothing was saved there (%).', OLD.shop_id, TG_TABLE_NAME
      USING ERRCODE = 'SC050';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER bulk_sales_shop_access BEFORE INSERT OR UPDATE ON public.bulk_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER buyers_shop_access BEFORE INSERT OR UPDATE ON public.buyers FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER cash_loans_shop_access BEFORE INSERT OR UPDATE ON public.cash_loans FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER closed_periods_shop_access BEFORE INSERT OR UPDATE ON public.closed_periods FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER counter_revenue_lines_shop_access BEFORE INSERT OR UPDATE ON public.counter_revenue_lines FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER daily_revenue_shop_access BEFORE INSERT OR UPDATE ON public.daily_revenue FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER deferred_payments_shop_access BEFORE INSERT OR UPDATE ON public.deferred_payments FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER deferred_sales_shop_access BEFORE INSERT OR UPDATE ON public.deferred_sales FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER expenses_shop_access BEFORE INSERT OR UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER invoices_shop_access BEFORE INSERT OR UPDATE ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER loan_repayments_shop_access BEFORE INSERT OR UPDATE ON public.loan_repayments FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER pack_receipts_shop_access BEFORE INSERT OR UPDATE ON public.pack_receipts FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER revenue_lines_shop_access BEFORE INSERT OR UPDATE ON public.revenue_lines FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER stock_movements_shop_access BEFORE INSERT OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
-- SC051: a session sits only in a shop its account works in. Every page reads
-- the session's shop, so this is what keeps a person out of another shop's
-- books. No shop at all is allowed: the session is asked to choose one.
CREATE FUNCTION public.enforce_session_shop() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.shop_id IS NOT NULL AND NOT user_may_work_in(NEW.user_id, NEW.shop_id) THEN
    RAISE EXCEPTION 'That account does not work at shop %.', NEW.shop_id
      USING ERRCODE = 'SC051';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER sessions_shop_access BEFORE INSERT OR UPDATE OF shop_id, user_id ON public.sessions FOR EACH ROW EXECUTE FUNCTION public.enforce_session_shop();--> statement-breakpoint
CREATE TRIGGER user_shops_audit AFTER INSERT OR DELETE OR UPDATE ON public.user_shops FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER user_shops_initial_version BEFORE INSERT ON public.user_shops FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();--> statement-breakpoint
CREATE TRIGGER user_shops_no_delete BEFORE DELETE ON public.user_shops FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
CREATE TRIGGER user_shops_version BEFORE UPDATE ON public.user_shops FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();--> statement-breakpoint
-- The app reads who works where; only admin_set_user_shops writes it.
REVOKE INSERT, UPDATE, DELETE ON TABLE public.user_shops FROM statcat_app;--> statement-breakpoint
REVOKE ALL ON SEQUENCE public.user_shops_id_seq FROM statcat_app;--> statement-breakpoint
GRANT SELECT ON TABLE public.user_shops TO statcat_app;--> statement-breakpoint
-- Sets the shops an account works in: every shop, or exactly these. Shops it
-- had and is no longer given are ended, not deleted, and its sessions in them
-- are asked to choose again. Unchanged shops are left as they are. SECURITY
-- DEFINER; the owner only, like every other change to an account.
CREATE FUNCTION public.admin_set_user_shops(p_user_id uuid, p_all_shops boolean, p_shop_ids bigint[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  target_role app_role;
  wanted bigint[] := CASE WHEN p_all_shops THEN '{}'::bigint[]
                          ELSE coalesce(p_shop_ids, '{}'::bigint[]) END;
  missing bigint;
BEGIN
  IF NOT actor_is_owner() THEN
    RAISE EXCEPTION 'Only the owner may change which shops someone works in.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT role INTO target_role FROM app_users WHERE id = p_user_id FOR UPDATE;
  IF target_role IS NULL THEN
    RAISE EXCEPTION 'No such account.' USING ERRCODE = 'no_data_found';
  END IF;
  IF target_role = 'owner' THEN
    RAISE EXCEPTION 'The owner works in every shop.' USING ERRCODE = 'SC052';
  END IF;

  SELECT w INTO missing FROM unnest(wanted) AS w
   WHERE NOT EXISTS (SELECT 1 FROM shops WHERE id = w) LIMIT 1;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'There is no shop %.', missing USING ERRCODE = 'SC052';
  END IF;

  UPDATE app_users SET all_shops = p_all_shops, updated_at = now()
   WHERE id = p_user_id AND all_shops IS DISTINCT FROM p_all_shops;

  UPDATE user_shops SET ended_at = now(), ended_by = current_actor_id(), updated_at = now()
   WHERE user_id = p_user_id AND ended_at IS NULL AND NOT (shop_id = ANY (wanted));

  INSERT INTO user_shops (user_id, shop_id, granted_by)
  SELECT p_user_id, w, current_actor_id()
    FROM (SELECT DISTINCT unnest(wanted) AS w) given
   WHERE NOT EXISTS (SELECT 1 FROM user_shops
                      WHERE user_id = p_user_id AND shop_id = given.w AND ended_at IS NULL);

  -- Sessions in a shop taken away choose again.
  UPDATE sessions SET shop_id = NULL
   WHERE user_id = p_user_id AND shop_id IS NOT NULL
     AND NOT user_may_work_in(p_user_id, shop_id);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_set_user_shops(p_user_id uuid, p_all_shops boolean, p_shop_ids bigint[]) FROM PUBLIC;--> statement-breakpoint
GRANT ALL ON FUNCTION public.admin_set_user_shops(p_user_id uuid, p_all_shops boolean, p_shop_ids bigint[]) TO statcat_app;--> statement-breakpoint
-- As before, and an owner made an administrator or member keeps every shop
-- they worked in, rather than losing them all at once.
CREATE OR REPLACE FUNCTION public.admin_set_user_role(p_user_id uuid, p_role public.app_role) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NOT actor_is_owner() THEN
    RAISE EXCEPTION 'Only the owner may change a role.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  UPDATE app_users
     SET role = p_role,
         all_shops = all_shops OR (role = 'owner' AND p_role <> 'owner')
   WHERE id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No such account.' USING ERRCODE = 'no_data_found';
  END IF;
END;
$$;
--> statement-breakpoint
-- As before, and the new account starts in no shop: the caller gives it its
-- shops in the same transaction (lib/auth/administration.ts), so an account
-- added without them can sign in nowhere rather than everywhere.
CREATE OR REPLACE FUNCTION public.admin_create_user(p_email text, p_role public.app_role, p_display_name text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  new_id uuid;
BEGIN
  IF NOT actor_is_owner() THEN
    RAISE EXCEPTION 'Only the owner may create an account.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  INSERT INTO app_users (email, role, display_name, must_change_password, all_shops)
  VALUES (p_email, p_role, nullif(btrim(p_display_name), ''), false, false)
  ON CONFLICT (lower(email)) DO NOTHING
  RETURNING id INTO new_id;

  IF new_id IS NULL THEN
    RAISE EXCEPTION 'An account with that email address already exists.'
      USING ERRCODE = 'unique_violation';
  END IF;

  RETURN new_id;
END;
$$;

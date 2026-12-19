-- Bank balances (2026-12-16): the owner can see what the business's bank
-- accounts hold, read through SimpleFIN Bridge. Optional, and nothing in the
-- books reads from it: a day, a report or a figure never waits on a bank.
--
--   bank_links     the connection, one open at a time. access_sealed is the
--                  access URL SimpleFIN issues, encrypted by the application
--                  with BANK_LINK_KEY, which lives in .env and never here. The
--                  application role cannot select it; bank_link_access gives
--                  it to the owner alone, and the audit trail never holds it.
--                  Disconnecting ends the link; it is never deleted.
--   bank_accounts  each account a link found, with its last balance. The
--                  owner may hide one, which keeps it out of the total, and
--                  says which shop's money it holds: one shop, or every shop
--                  (shop_id null). A retired shop takes no new account
--                  (SC027), and the shop guards apply as on every shop table.
--   bank_balances  each balance as it came, never changed or deleted.
--
--   SC074  Bank balances are the owner's: only the owner connects, checks,
--          hides or disconnects, and only the owner reads the access.
--   SC075  A change to bank records that cannot be made: a link's access and
--          who connected it never change, an ended link stays ended and is
--          not checked again, an account stays with its link and is not
--          added to an ended one, and a recorded balance never changes.

CREATE TABLE "bank_accounts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bank_accounts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"link_id" bigint NOT NULL,
	"remote_id" text NOT NULL,
	"institution" text,
	"name" text NOT NULL,
	"currency" text NOT NULL,
	"balance_cents" bigint,
	"available_cents" bigint,
	"balance_at" timestamp with time zone,
	"read_error" text,
	"hidden" boolean DEFAULT false NOT NULL,
	"shop_id" bigint,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "bank_accounts_currency" CHECK ("bank_accounts"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "bank_accounts_name_len" CHECK (char_length("bank_accounts"."name") between 1 and 200 and ("bank_accounts"."institution" is null or char_length("bank_accounts"."institution") between 1 and 200)),
	CONSTRAINT "bank_accounts_read_error_len" CHECK ("bank_accounts"."read_error" is null or char_length("bank_accounts"."read_error") between 1 and 300)
);
--> statement-breakpoint
CREATE TABLE "bank_balances" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bank_balances_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"account_id" bigint NOT NULL,
	"balance_cents" bigint NOT NULL,
	"available_cents" bigint,
	"balance_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bank_links" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bank_links_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"access_sealed" text NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"connected_by" uuid,
	"checked_at" timestamp with time zone,
	"check_error" text,
	"ended_at" timestamp with time zone,
	"ended_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_links_sealed_len" CHECK (length("bank_links"."access_sealed") between 40 and 4000),
	CONSTRAINT "bank_links_check_error_len" CHECK ("bank_links"."check_error" is null or char_length("bank_links"."check_error") between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD CONSTRAINT "bank_accounts_link_id_bank_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."bank_links"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD CONSTRAINT "bank_accounts_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD CONSTRAINT "bank_accounts_updated_by_app_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_balances" ADD CONSTRAINT "bank_balances_account_id_bank_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."bank_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_links" ADD CONSTRAINT "bank_links_connected_by_app_users_id_fk" FOREIGN KEY ("connected_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_links" ADD CONSTRAINT "bank_links_ended_by_app_users_id_fk" FOREIGN KEY ("ended_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bank_accounts_remote_uq" ON "bank_accounts" USING btree ("link_id","remote_id");--> statement-breakpoint
CREATE INDEX "bank_accounts_shop_idx" ON "bank_accounts" USING btree ("shop_id");--> statement-breakpoint
CREATE INDEX "bank_balances_account_idx" ON "bank_balances" USING btree ("account_id","balance_at");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_links_open_uq" ON "bank_links" USING btree ((true)) WHERE "bank_links"."ended_at" is null;
--> statement-breakpoint
CREATE FUNCTION public.enforce_bank_owner() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  -- The schema owner's own connection (tests, the tool container) names no actor.
  IF current_user = 'statcat_app' AND NOT actor_is_owner() THEN
    RAISE EXCEPTION 'Only the owner connects, checks or changes bank balances.'
      USING ERRCODE = 'SC074';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.enforce_bank_link() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.access_sealed IS DISTINCT FROM OLD.access_sealed
     OR NEW.connected_at IS DISTINCT FROM OLD.connected_at
     OR NEW.connected_by IS DISTINCT FROM OLD.connected_by
     OR (OLD.ended_at IS NOT NULL AND (
           NEW.ended_at IS DISTINCT FROM OLD.ended_at
           OR NEW.ended_by IS DISTINCT FROM OLD.ended_by
           OR NEW.checked_at IS DISTINCT FROM OLD.checked_at
           OR NEW.check_error IS DISTINCT FROM OLD.check_error)) THEN
    RAISE EXCEPTION 'That change to a bank connection cannot be made.' USING ERRCODE = 'SC075';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.enforce_bank_account() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  link_ended timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.link_id IS DISTINCT FROM OLD.link_id
                           OR NEW.remote_id IS DISTINCT FROM OLD.remote_id) THEN
    RAISE EXCEPTION 'A bank account stays with the connection that found it.'
      USING ERRCODE = 'SC075';
  END IF;
  SELECT ended_at INTO link_ended FROM bank_links WHERE id = NEW.link_id;
  -- An ended link's accounts keep their last figures; only hiding still changes.
  IF link_ended IS NOT NULL AND (
       TG_OP = 'INSERT'
       OR NEW.balance_cents IS DISTINCT FROM OLD.balance_cents
       OR NEW.available_cents IS DISTINCT FROM OLD.available_cents
       OR NEW.balance_at IS DISTINCT FROM OLD.balance_at
       OR NEW.name IS DISTINCT FROM OLD.name
       OR NEW.institution IS DISTINCT FROM OLD.institution
       OR NEW.currency IS DISTINCT FROM OLD.currency
       OR NEW.read_error IS DISTINCT FROM OLD.read_error) THEN
    RAISE EXCEPTION 'Bank connection % has ended, so its accounts are not checked again.', NEW.link_id
      USING ERRCODE = 'SC075';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.block_bank_balance_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  RAISE EXCEPTION 'A recorded bank balance never changes.' USING ERRCODE = 'SC075';
END;
$$;
--> statement-breakpoint
-- The open link's sealed access, for the owner. SECURITY DEFINER because the
-- application role holds no SELECT on the column. Null when nothing is open.
CREATE FUNCTION public.bank_link_access(p_link bigint) RETURNS text
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  sealed text;
BEGIN
  IF NOT actor_is_owner() THEN
    RAISE EXCEPTION 'Only the owner reads the bank connection.' USING ERRCODE = 'SC074';
  END IF;
  SELECT access_sealed INTO sealed FROM bank_links WHERE id = p_link AND ended_at IS NULL;
  RETURN sealed;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.bank_link_access(bigint) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.bank_link_access(bigint) TO statcat_app;--> statement-breakpoint
-- The sealed access joins the other secrets kept out of the audit trail.
CREATE OR REPLACE FUNCTION public.redact_sensitive(payload jsonb) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT CASE WHEN payload IS NULL THEN NULL ELSE
    payload - 'password_hash' - 'setup_token_hash' - 'token_hash' - 'search_vector' - 'image'
            - 'code_hash' - 'secret' - 'access_sealed'
  END;
$$;--> statement-breakpoint
CREATE TRIGGER bank_links_owner BEFORE INSERT OR UPDATE ON public.bank_links FOR EACH ROW EXECUTE FUNCTION public.enforce_bank_owner();--> statement-breakpoint
CREATE TRIGGER bank_links_rules BEFORE UPDATE ON public.bank_links FOR EACH ROW EXECUTE FUNCTION public.enforce_bank_link();--> statement-breakpoint
CREATE TRIGGER bank_links_audit AFTER INSERT OR DELETE OR UPDATE ON public.bank_links FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER bank_links_initial_version BEFORE INSERT ON public.bank_links FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();--> statement-breakpoint
CREATE TRIGGER bank_links_version BEFORE UPDATE ON public.bank_links FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();--> statement-breakpoint
CREATE TRIGGER bank_links_no_delete BEFORE DELETE ON public.bank_links FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
CREATE TRIGGER bank_accounts_owner BEFORE INSERT OR UPDATE ON public.bank_accounts FOR EACH ROW EXECUTE FUNCTION public.enforce_bank_owner();--> statement-breakpoint
CREATE TRIGGER bank_accounts_rules BEFORE INSERT OR UPDATE ON public.bank_accounts FOR EACH ROW EXECUTE FUNCTION public.enforce_bank_account();--> statement-breakpoint
CREATE TRIGGER bank_accounts_audit AFTER INSERT OR DELETE OR UPDATE ON public.bank_accounts FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER bank_accounts_initial_version BEFORE INSERT ON public.bank_accounts FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();--> statement-breakpoint
CREATE TRIGGER bank_accounts_version BEFORE UPDATE ON public.bank_accounts FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();--> statement-breakpoint
CREATE TRIGGER bank_accounts_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.bank_accounts FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();--> statement-breakpoint
CREATE TRIGGER bank_accounts_shop_access BEFORE INSERT OR UPDATE ON public.bank_accounts FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER bank_accounts_no_delete BEFORE DELETE ON public.bank_accounts FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
CREATE TRIGGER bank_balances_owner BEFORE INSERT ON public.bank_balances FOR EACH ROW EXECUTE FUNCTION public.enforce_bank_owner();--> statement-breakpoint
CREATE TRIGGER bank_balances_fixed BEFORE UPDATE ON public.bank_balances FOR EACH ROW EXECUTE FUNCTION public.block_bank_balance_change();--> statement-breakpoint
CREATE TRIGGER bank_balances_audit AFTER INSERT OR DELETE OR UPDATE ON public.bank_balances FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER bank_balances_no_delete BEFORE DELETE ON public.bank_balances FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
-- The application never reads the sealed access directly, and never deletes.
REVOKE SELECT ON TABLE public.bank_links FROM statcat_app;--> statement-breakpoint
GRANT SELECT (id, connected_at, connected_by, checked_at, check_error, ended_at, ended_by, version, created_at, updated_at) ON TABLE public.bank_links TO statcat_app;--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON TABLE public.bank_links, public.bank_accounts, public.bank_balances FROM statcat_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE public.bank_balances FROM statcat_app;

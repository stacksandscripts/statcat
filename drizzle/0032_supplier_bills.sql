-- Supplier bills (the owner, 2026-12-06): what the shop owes, to whom and by when.
--
--   supplier_bills  a bill from a supplier (a payee) for something filed
--                   under an expense category, with the day on the bill, the
--                   day it is due and the supplier's own number. Nothing is
--                   spent until it is paid.
--   expenses.bill_id
--                   paying a bill records an expense on the day the money
--                   went out, so revenue, reports and profit and loss count
--                   it then. Several payments may settle one bill.
--
--   SC070  A bill names a supplier paid under its category, which neither
--          pays staff nor is one the app files into. A bill with payments
--          cannot be voided, moved to another shop, or made smaller than
--          what was paid.
--   SC071  A payment is of a bill that stands, in the same shop, dated on or
--          after the bill, never more than is left to pay, and stays with
--          its bill. It is filed under the bill's category and supplier.

CREATE TABLE "supplier_bills" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "supplier_bills_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"shop_id" bigint NOT NULL,
	"business_date" date NOT NULL,
	"due_date" date NOT NULL,
	"payee_id" bigint NOT NULL,
	"category_id" bigint NOT NULL,
	"reference" text,
	"amount_cents" bigint NOT NULL,
	"notes" text,
	"version" integer DEFAULT 1 NOT NULL,
	"idempotency_key" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	CONSTRAINT "supplier_bills_amount" CHECK ("supplier_bills"."amount_cents" > 0),
	CONSTRAINT "supplier_bills_due" CHECK ("supplier_bills"."due_date" >= "supplier_bills"."business_date"),
	CONSTRAINT "supplier_bills_reference" CHECK ("supplier_bills"."reference" is null or ("supplier_bills"."reference" = btrim("supplier_bills"."reference") and char_length("supplier_bills"."reference") between 1 and 60))
);
--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "bill_id" bigint;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_payee_id_payees_id_fk" FOREIGN KEY ("payee_id") REFERENCES "public"."payees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_category_id_expense_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."expense_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_created_by_app_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_updated_by_app_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_voided_by_app_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "supplier_bills_shop_due_idx" ON "supplier_bills" USING btree ("shop_id","due_date");--> statement-breakpoint
CREATE INDEX "supplier_bills_payee_idx" ON "supplier_bills" USING btree ("payee_id");--> statement-breakpoint
CREATE INDEX "supplier_bills_category_idx" ON "supplier_bills" USING btree ("category_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_bills_idempotency_uq" ON "supplier_bills" USING btree ("idempotency_key") WHERE "supplier_bills"."idempotency_key" is not null;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_bill_id_supplier_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."supplier_bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "expenses_bill_idx" ON "expenses" USING btree ("bill_id");
--> statement-breakpoint
-- What has been paid of a bill: its live payments.
CREATE FUNCTION public.bill_paid(p_bill bigint) RETURNS bigint
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT coalesce(sum(amount_cents), 0)::bigint FROM expenses
   WHERE bill_id = p_bill AND voided_at IS NULL;
$$;
--> statement-breakpoint
CREATE FUNCTION public.enforce_supplier_bill() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  cat record;
  paid bigint;
BEGIN
  IF TG_OP = 'INSERT' OR NEW.category_id <> OLD.category_id OR NEW.payee_id <> OLD.payee_id THEN
    SELECT pays_staff, system_key INTO cat FROM expense_categories WHERE id = NEW.category_id;
    IF cat.pays_staff OR cat.system_key IS NOT NULL THEN
      RAISE EXCEPTION 'A bill is not filed under category %, which pays staff or is the app''s own.',
        NEW.category_id USING ERRCODE = 'SC070';
    END IF;
    -- A merge repoints a bill to the name kept, which carries the tags over.
    IF TG_OP = 'INSERT' AND NOT EXISTS (
      SELECT 1 FROM payee_categories
       WHERE payee_id = NEW.payee_id AND category_id = NEW.category_id AND is_active
    ) THEN
      RAISE EXCEPTION 'Supplier % is not paid under category %.', NEW.payee_id, NEW.category_id
        USING ERRCODE = 'SC070';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    paid := bill_paid(NEW.id);
    IF paid > 0 THEN
      IF NEW.voided_at IS NOT NULL AND OLD.voided_at IS NULL THEN
        RAISE EXCEPTION 'Bill % has payments; void them first.', NEW.id USING ERRCODE = 'SC070';
      END IF;
      IF NEW.shop_id <> OLD.shop_id OR NEW.business_date > OLD.business_date THEN
        RAISE EXCEPTION 'Bill % has payments, so it stays in its shop and is not dated after them.',
          NEW.id USING ERRCODE = 'SC070';
      END IF;
      IF NEW.amount_cents < paid THEN
        RAISE EXCEPTION 'Bill % has % paid, more than %.', NEW.id, paid, NEW.amount_cents
          USING ERRCODE = 'SC070';
      END IF;
    END IF;
    IF OLD.voided_at IS NOT NULL AND NEW.voided_at IS NULL THEN
      RAISE EXCEPTION 'Bill % was voided and stays so.', NEW.id USING ERRCODE = 'SC070';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.enforce_bill_payment() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  bill record;
  paid bigint;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.bill_id IS DISTINCT FROM OLD.bill_id THEN
      RAISE EXCEPTION 'Expense % stays with the bill it paid.', NEW.id USING ERRCODE = 'SC071';
    END IF;
    IF NEW.bill_id IS NULL
       OR (NEW.amount_cents = OLD.amount_cents AND NEW.business_date = OLD.business_date
           AND NEW.shop_id = OLD.shop_id
           AND (NEW.voided_at IS NOT NULL OR OLD.voided_at IS NULL)) THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.bill_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Payments of one bill wait for each other here, so two cannot both fit.
  SELECT * INTO bill FROM supplier_bills WHERE id = NEW.bill_id FOR NO KEY UPDATE;
  IF bill.voided_at IS NOT NULL OR bill.shop_id <> NEW.shop_id
     OR NEW.business_date < bill.business_date THEN
    RAISE EXCEPTION 'A payment is of a bill that stands, in its shop, on or after its date.'
      USING ERRCODE = 'SC071';
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.category_id := bill.category_id;
    NEW.payee_id := bill.payee_id;
  END IF;

  IF NEW.voided_at IS NULL THEN
    paid := bill_paid(bill.id)
            - CASE WHEN TG_OP = 'UPDATE' AND OLD.voided_at IS NULL THEN OLD.amount_cents ELSE 0 END;
    IF paid + NEW.amount_cents > bill.amount_cents THEN
      RAISE EXCEPTION 'Bill % has % left to pay.', bill.id, bill.amount_cents - paid
        USING ERRCODE = 'SC071';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER expenses_bill BEFORE INSERT OR UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.enforce_bill_payment();--> statement-breakpoint
CREATE TRIGGER supplier_bills_rules BEFORE INSERT OR UPDATE ON public.supplier_bills FOR EACH ROW EXECUTE FUNCTION public.enforce_supplier_bill();--> statement-breakpoint
CREATE TRIGGER supplier_bills_audit AFTER INSERT OR DELETE OR UPDATE ON public.supplier_bills FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER supplier_bills_closed_period BEFORE INSERT OR UPDATE ON public.supplier_bills FOR EACH ROW EXECUTE FUNCTION public.enforce_closed_period();--> statement-breakpoint
CREATE TRIGGER supplier_bills_initial_version BEFORE INSERT ON public.supplier_bills FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();--> statement-breakpoint
CREATE TRIGGER supplier_bills_no_delete BEFORE DELETE ON public.supplier_bills FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
CREATE TRIGGER supplier_bills_shop_trading BEFORE INSERT OR UPDATE OF shop_id ON public.supplier_bills FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_trading();--> statement-breakpoint
CREATE TRIGGER supplier_bills_version BEFORE UPDATE ON public.supplier_bills FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();--> statement-breakpoint
CREATE TRIGGER supplier_bills_entry_date BEFORE INSERT OR UPDATE OF business_date ON public.supplier_bills FOR EACH ROW EXECUTE FUNCTION public.enforce_entry_date();--> statement-breakpoint
CREATE TRIGGER supplier_bills_shop_access BEFORE INSERT OR UPDATE ON public.supplier_bills FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.supplier_bills TO statcat_app;--> statement-breakpoint
GRANT SELECT, USAGE ON SEQUENCE public.supplier_bills_id_seq TO statcat_app;

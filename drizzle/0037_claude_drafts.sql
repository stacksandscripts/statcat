-- AI access drafts (2026-12-17): an assistant with a key that may draft can
-- propose a new expense, a correction or a void. It writes nothing to the
-- books: a person signed in to Statcat opens the draft, checks it on the
-- usual review screen and confirms it, and the save is theirs, through the
-- usual form, with every rule that form has. The owner chose this on
-- 2026-12-17 ("drafts that a person confirms").
--
--   claude_keys.scopes  gains 'drafts', which a key has only if the owner
--                       ticks it.
--   claude_drafts       one proposal: the key and its maker, the shop, what
--                       kind it is (expense, correct, void), the entry and
--                       the version it was proposed against, the proposed
--                       values, the assistant's reason, and when it expires
--                       (48 hours after it was made). Closed once, as
--                       confirmed or discarded, by whoever did it. Never
--                       deleted.
--
--   SC078  A draft is fixed: only an open draft is closed, once, by the
--          person signed in, and an expired draft is not confirmed.
--   SC079  A draft the key may not make: the key is not in force, cannot
--          draft, does not read that shop, already has 50 open drafts, or
--          proposes pay (the assistant never drafts a salary).

CREATE TABLE "claude_drafts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "claude_drafts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"key_id" bigint NOT NULL,
	"made_by" uuid NOT NULL,
	"shop_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"entry_kind" text,
	"entry_id" bigint,
	"entry_version" integer,
	"proposal" jsonb NOT NULL,
	"reason" text,
	"idempotency_key" uuid DEFAULT gen_random_uuid() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"outcome" text,
	"close_note" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "claude_drafts_kind_known" CHECK ("claude_drafts"."kind" in ('expense','correct','void')),
	CONSTRAINT "claude_drafts_entry_whole" CHECK (("claude_drafts"."kind" = 'expense' and "claude_drafts"."entry_kind" is null and "claude_drafts"."entry_id" is null and "claude_drafts"."entry_version" is null) or ("claude_drafts"."kind" <> 'expense' and "claude_drafts"."entry_kind" is not null and "claude_drafts"."entry_id" is not null and "claude_drafts"."entry_version" is not null)),
	CONSTRAINT "claude_drafts_proposal_object" CHECK (jsonb_typeof("claude_drafts"."proposal") = 'object'),
	CONSTRAINT "claude_drafts_reason_len" CHECK (("claude_drafts"."reason" is null and "claude_drafts"."kind" = 'expense') or char_length("claude_drafts"."reason") between 3 and 500),
	CONSTRAINT "claude_drafts_closed_whole" CHECK (("claude_drafts"."closed_at" is null and "claude_drafts"."closed_by" is null and "claude_drafts"."outcome" is null and "claude_drafts"."close_note" is null) or ("claude_drafts"."closed_at" is not null and "claude_drafts"."closed_by" is not null and "claude_drafts"."outcome" in ('confirmed','discarded') and ("claude_drafts"."close_note" is null or char_length("claude_drafts"."close_note") between 1 and 300)))
);
--> statement-breakpoint
ALTER TABLE "claude_keys" DROP CONSTRAINT "claude_keys_scopes_known";--> statement-breakpoint
ALTER TABLE "claude_drafts" ADD CONSTRAINT "claude_drafts_key_id_claude_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."claude_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claude_drafts" ADD CONSTRAINT "claude_drafts_made_by_app_users_id_fk" FOREIGN KEY ("made_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claude_drafts" ADD CONSTRAINT "claude_drafts_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claude_drafts" ADD CONSTRAINT "claude_drafts_closed_by_app_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "claude_drafts_key_idx" ON "claude_drafts" USING btree ("key_id");--> statement-breakpoint
CREATE INDEX "claude_drafts_shop_idx" ON "claude_drafts" USING btree ("shop_id");--> statement-breakpoint
CREATE UNIQUE INDEX "claude_drafts_idempotency_uq" ON "claude_drafts" USING btree ("idempotency_key");--> statement-breakpoint
ALTER TABLE "claude_keys" ADD CONSTRAINT "claude_keys_scopes_known" CHECK (cardinality("claude_keys"."scopes") >= 1 and "claude_keys"."scopes" <@ array['books','stock','owed','pay','bank','drafts']::text[]);
--> statement-breakpoint
CREATE FUNCTION public.prepare_claude_draft() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  k record;
  category bigint;
BEGIN
  NEW.created_at := now();
  NEW.updated_at := now();
  NEW.expires_at := now() + interval '48 hours';
  IF NEW.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'A draft is not made closed.' USING ERRCODE = 'SC078';
  END IF;
  SELECT made_by, scopes, all_shops, revoked_at, expires_at INTO k
    FROM claude_keys WHERE id = NEW.key_id;
  IF NOT FOUND OR k.revoked_at IS NOT NULL OR k.expires_at <= now()
     OR NOT EXISTS (SELECT 1 FROM app_users
                     WHERE id = k.made_by AND role = 'owner' AND status = 'active') THEN
    RAISE EXCEPTION 'That key is not in force, so it cannot draft.' USING ERRCODE = 'SC079';
  END IF;
  IF NOT ('drafts' = ANY (k.scopes)) THEN
    RAISE EXCEPTION 'That key cannot draft. The owner can make a key that does.' USING ERRCODE = 'SC079';
  END IF;
  IF NEW.made_by IS DISTINCT FROM k.made_by
     OR (current_user = 'statcat_app' AND NEW.made_by IS DISTINCT FROM current_actor_id()) THEN
    RAISE EXCEPTION 'A draft is made as the owner whose key proposed it.' USING ERRCODE = 'SC079';
  END IF;
  IF NOT user_may_work_in(k.made_by, NEW.shop_id)
     OR NOT (k.all_shops OR EXISTS (SELECT 1 FROM claude_key_shops
                                     WHERE key_id = NEW.key_id AND shop_id = NEW.shop_id)) THEN
    RAISE EXCEPTION 'That key does not read shop %, so it cannot draft there.', NEW.shop_id
      USING ERRCODE = 'SC079';
  END IF;
  -- Keyed by the key, so two drafts at once cannot both slip under the limit.
  PERFORM pg_advisory_xact_lock(hashtext('claude_drafts'), NEW.key_id::int);
  IF (SELECT count(*) FROM claude_drafts
       WHERE key_id = NEW.key_id AND closed_at IS NULL AND expires_at > now()) >= 50 THEN
    RAISE EXCEPTION 'That key already has 50 drafts waiting. Confirm or discard some first.'
      USING ERRCODE = 'SC079';
  END IF;
  IF NEW.kind = 'expense' THEN
    category := CASE WHEN NEW.proposal->>'categoryId' ~ '^[0-9]{1,18}$'
                     THEN (NEW.proposal->>'categoryId')::bigint END;
    IF category IS NULL OR NOT EXISTS (SELECT 1 FROM expense_categories WHERE id = category) THEN
      RAISE EXCEPTION 'A drafted expense names a category.' USING ERRCODE = 'SC079';
    END IF;
    IF EXISTS (SELECT 1 FROM expense_categories WHERE id = category AND pays_staff) THEN
      RAISE EXCEPTION 'Pay is never drafted: record it on the Pay page.' USING ERRCODE = 'SC079';
    END IF;
  ELSIF NEW.entry_kind = 'expense' AND EXISTS (
          SELECT 1 FROM expenses e JOIN expense_categories c ON c.id = e.category_id
           WHERE e.id = NEW.entry_id AND c.pays_staff) THEN
    RAISE EXCEPTION 'Pay is never drafted: correct it on the expense itself.' USING ERRCODE = 'SC079';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.enforce_claude_draft_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF OLD.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Draft % is already %, and stays as it is.', OLD.id, OLD.outcome
      USING ERRCODE = 'SC078';
  END IF;
  IF NEW.key_id IS DISTINCT FROM OLD.key_id
     OR NEW.made_by IS DISTINCT FROM OLD.made_by
     OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
     OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.entry_kind IS DISTINCT FROM OLD.entry_kind
     OR NEW.entry_id IS DISTINCT FROM OLD.entry_id
     OR NEW.entry_version IS DISTINCT FROM OLD.entry_version
     OR NEW.proposal IS DISTINCT FROM OLD.proposal
     OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'What a draft proposes never changes. Discard it and ask again.'
      USING ERRCODE = 'SC078';
  END IF;
  IF NEW.closed_at IS NULL THEN
    RAISE EXCEPTION 'A draft changes only by being confirmed or discarded.' USING ERRCODE = 'SC078';
  END IF;
  IF NEW.outcome = 'confirmed' AND OLD.expires_at <= now() THEN
    RAISE EXCEPTION 'Draft % has expired. Ask the assistant again.', OLD.id USING ERRCODE = 'SC078';
  END IF;
  IF current_user = 'statcat_app' AND NEW.closed_by IS DISTINCT FROM current_actor_id() THEN
    RAISE EXCEPTION 'A draft is closed by the person who is signed in.' USING ERRCODE = 'SC078';
  END IF;
  NEW.closed_at := now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER claude_drafts_prepare BEFORE INSERT ON public.claude_drafts FOR EACH ROW EXECUTE FUNCTION public.prepare_claude_draft();--> statement-breakpoint
CREATE TRIGGER claude_drafts_rules BEFORE UPDATE ON public.claude_drafts FOR EACH ROW EXECUTE FUNCTION public.enforce_claude_draft_change();--> statement-breakpoint
CREATE TRIGGER claude_drafts_shop_access BEFORE INSERT OR UPDATE ON public.claude_drafts FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER claude_drafts_audit AFTER INSERT OR DELETE OR UPDATE ON public.claude_drafts FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER claude_drafts_initial_version BEFORE INSERT ON public.claude_drafts FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();--> statement-breakpoint
CREATE TRIGGER claude_drafts_version BEFORE UPDATE ON public.claude_drafts FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();--> statement-breakpoint
CREATE TRIGGER claude_drafts_no_delete BEFORE DELETE ON public.claude_drafts FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.claude_drafts TO statcat_app;--> statement-breakpoint
GRANT SELECT, USAGE ON SEQUENCE public.claude_drafts_id_seq TO statcat_app;--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON TABLE public.claude_drafts FROM statcat_app;

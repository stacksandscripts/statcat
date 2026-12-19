-- Claude access (2026-12-17): the owner can let Claude (Claude Code or Claude
-- Desktop on a computer in the business's tailnet) read the books through
-- Statcat's MCP service, with a key made for it. Nothing here opens a port or
-- reads a figure; this is only the keys.
--
--   claude_keys       one key: a label, the hash of the key (never the key),
--                     its last four characters, who made it, its scopes
--                     (books, stock, owed, pay, bank), whether it reads every
--                     shop its maker works in or only the shops listed for
--                     it, and when it expires (at most 366 days after it was
--                     made). Revoked with a reason, never deleted. The
--                     application role cannot select the hash;
--                     claude_key_check() answers for a presented key.
--   claude_key_shops  the shops of a key that is not for every shop, fixed in
--                     the transaction that makes the key.
--
--   SC076  Claude keys are the owner's: only the owner makes, renames or
--          revokes one, and a key is made by (and reads as) an owner.
--   SC077  A change to a Claude key that cannot be made: what a key reads,
--          its hash and its expiry never change, a revoked key stays revoked,
--          a key lists its shops only when it is made and only shops its
--          maker works in, and a key reads every shop or lists at least one.

CREATE TABLE "claude_key_shops" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "claude_key_shops_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"key_id" bigint NOT NULL,
	"shop_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "claude_keys" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "claude_keys_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"label" text NOT NULL,
	"token_hash" text NOT NULL,
	"token_hint" text NOT NULL,
	"made_by" uuid NOT NULL,
	"all_shops" boolean DEFAULT false NOT NULL,
	"scopes" text[] NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"revoke_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "claude_keys_label_len" CHECK (char_length("claude_keys"."label") between 1 and 80),
	CONSTRAINT "claude_keys_token_hash_form" CHECK ("claude_keys"."token_hash" ~ '^[A-Za-z0-9_-]{43}$'),
	CONSTRAINT "claude_keys_token_hint_form" CHECK ("claude_keys"."token_hint" ~ '^[A-Za-z0-9_-]{4}$'),
	CONSTRAINT "claude_keys_scopes_known" CHECK (cardinality("claude_keys"."scopes") >= 1 and "claude_keys"."scopes" <@ array['books','stock','owed','pay','bank']::text[]),
	CONSTRAINT "claude_keys_expiry_window" CHECK ("claude_keys"."expires_at" > "claude_keys"."created_at" and "claude_keys"."expires_at" <= "claude_keys"."created_at" + interval '366 days'),
	CONSTRAINT "claude_keys_revoked_whole" CHECK (("claude_keys"."revoked_at" is null and "claude_keys"."revoked_by" is null and "claude_keys"."revoke_reason" is null) or ("claude_keys"."revoked_at" is not null and char_length("claude_keys"."revoke_reason") between 1 and 300))
);
--> statement-breakpoint
ALTER TABLE "claude_key_shops" ADD CONSTRAINT "claude_key_shops_key_id_claude_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."claude_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claude_key_shops" ADD CONSTRAINT "claude_key_shops_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claude_keys" ADD CONSTRAINT "claude_keys_made_by_app_users_id_fk" FOREIGN KEY ("made_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claude_keys" ADD CONSTRAINT "claude_keys_revoked_by_app_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "claude_key_shops_uq" ON "claude_key_shops" USING btree ("key_id","shop_id");--> statement-breakpoint
CREATE INDEX "claude_key_shops_shop_idx" ON "claude_key_shops" USING btree ("shop_id");--> statement-breakpoint
CREATE UNIQUE INDEX "claude_keys_token_hash_uq" ON "claude_keys" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "claude_keys_made_by_idx" ON "claude_keys" USING btree ("made_by");
--> statement-breakpoint
CREATE FUNCTION public.enforce_claude_key_owner() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  -- The schema owner's own connection (npm run claude-key, tests) names no actor.
  IF current_user = 'statcat_app' AND NOT actor_is_owner() THEN
    RAISE EXCEPTION 'Only the owner makes, renames or revokes Claude keys.' USING ERRCODE = 'SC076';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.prepare_claude_key() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  -- The expiry window is measured from here, and claude_key_shops uses it to
  -- tell that the key was made in its own transaction.
  NEW.created_at := now();
  NEW.updated_at := now();
  IF NOT EXISTS (SELECT 1 FROM app_users
                  WHERE id = NEW.made_by AND role = 'owner' AND status = 'active') THEN
    RAISE EXCEPTION 'A Claude key is made by an active owner.' USING ERRCODE = 'SC076';
  END IF;
  IF current_user = 'statcat_app' AND NEW.made_by IS DISTINCT FROM current_actor_id() THEN
    RAISE EXCEPTION 'A Claude key is made by the owner who is signed in.' USING ERRCODE = 'SC076';
  END IF;
  IF NEW.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'A Claude key is not made revoked.' USING ERRCODE = 'SC077';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.enforce_claude_key_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.token_hash IS DISTINCT FROM OLD.token_hash
     OR NEW.token_hint IS DISTINCT FROM OLD.token_hint
     OR NEW.made_by IS DISTINCT FROM OLD.made_by
     OR NEW.all_shops IS DISTINCT FROM OLD.all_shops
     OR NEW.scopes IS DISTINCT FROM OLD.scopes
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'What a Claude key reads, and when it expires, never change. Make a new key instead.'
      USING ERRCODE = 'SC077';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND (
       NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
       OR NEW.revoked_by IS DISTINCT FROM OLD.revoked_by
       OR NEW.revoke_reason IS DISTINCT FROM OLD.revoke_reason
       OR NEW.label IS DISTINCT FROM OLD.label) THEN
    RAISE EXCEPTION 'Claude key % is revoked and stays as it is.', OLD.id USING ERRCODE = 'SC077';
  END IF;
  IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
     AND current_user = 'statcat_app' AND NEW.revoked_by IS DISTINCT FROM current_actor_id() THEN
    RAISE EXCEPTION 'A Claude key is revoked by the owner who is signed in.' USING ERRCODE = 'SC076';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- At commit: a key reads every shop, or lists at least one.
CREATE FUNCTION public.check_claude_key_shops() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  listed boolean;
BEGIN
  listed := EXISTS (SELECT 1 FROM claude_key_shops WHERE key_id = NEW.id);
  IF NOT NEW.all_shops AND NOT listed THEN
    RAISE EXCEPTION 'Claude key % names no shop. Choose its shops, or every shop.', NEW.id
      USING ERRCODE = 'SC077';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.enforce_claude_key_shop() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  k record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'The shops of a Claude key never change. Make a new key instead.'
      USING ERRCODE = 'SC077';
  END IF;
  -- Named columns: the application role cannot select token_hash.
  SELECT all_shops, created_at, revoked_at, made_by INTO k FROM claude_keys WHERE id = NEW.key_id;
  IF k.all_shops THEN
    RAISE EXCEPTION 'Claude key % already reads every shop.', NEW.key_id USING ERRCODE = 'SC077';
  END IF;
  -- now() is the start of this transaction, as was the key's created_at if
  -- the key was made in it.
  IF k.created_at IS DISTINCT FROM now() OR k.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'The shops of a Claude key are chosen when it is made. Make a new key instead.'
      USING ERRCODE = 'SC077';
  END IF;
  IF NOT user_may_work_in(k.made_by, NEW.shop_id) THEN
    RAISE EXCEPTION 'Claude key % cannot read shop %, which its maker does not work in.', NEW.key_id, NEW.shop_id
      USING ERRCODE = 'SC077';
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- For a presented key's hash: the key, its maker and what it reads now, or no
-- row when no such key is in force. In force means not revoked, not expired,
-- and made by an owner who is still active. Its shops are the ones its maker
-- still works in. SECURITY DEFINER because the application role holds no
-- SELECT on token_hash; it needs no actor, because the MCP service has none
-- until it knows the key.
CREATE FUNCTION public.claude_key_check(p_hash text)
    RETURNS TABLE(key_id bigint, made_by uuid, scopes text[], all_shops boolean, shop_ids bigint[])
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT k.id, k.made_by, k.scopes, k.all_shops,
         coalesce((SELECT array_agg(s.id ORDER BY s.id)
                     FROM shops s
                    WHERE user_may_work_in(k.made_by, s.id)
                      AND (k.all_shops OR EXISTS (SELECT 1 FROM claude_key_shops ks
                                                   WHERE ks.key_id = k.id AND ks.shop_id = s.id))),
                  '{}'::bigint[])
    FROM claude_keys k
    JOIN app_users u ON u.id = k.made_by
   WHERE k.token_hash = p_hash
     AND k.revoked_at IS NULL
     AND k.expires_at > now()
     AND u.status = 'active'
     AND u.role = 'owner';
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.claude_key_check(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.claude_key_check(text) TO statcat_app;--> statement-breakpoint
CREATE TRIGGER claude_keys_owner BEFORE INSERT OR UPDATE ON public.claude_keys FOR EACH ROW EXECUTE FUNCTION public.enforce_claude_key_owner();--> statement-breakpoint
CREATE TRIGGER claude_keys_prepare BEFORE INSERT ON public.claude_keys FOR EACH ROW EXECUTE FUNCTION public.prepare_claude_key();--> statement-breakpoint
CREATE TRIGGER claude_keys_rules BEFORE UPDATE ON public.claude_keys FOR EACH ROW EXECUTE FUNCTION public.enforce_claude_key_change();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER claude_keys_shops_named AFTER INSERT ON public.claude_keys DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_claude_key_shops();--> statement-breakpoint
CREATE TRIGGER claude_keys_audit AFTER INSERT OR DELETE OR UPDATE ON public.claude_keys FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER claude_keys_initial_version BEFORE INSERT ON public.claude_keys FOR EACH ROW EXECUTE FUNCTION public.force_initial_version();--> statement-breakpoint
CREATE TRIGGER claude_keys_version BEFORE UPDATE ON public.claude_keys FOR EACH ROW EXECUTE FUNCTION public.bump_row_version();--> statement-breakpoint
CREATE TRIGGER claude_keys_no_delete BEFORE DELETE ON public.claude_keys FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
CREATE TRIGGER claude_key_shops_owner BEFORE INSERT OR UPDATE ON public.claude_key_shops FOR EACH ROW EXECUTE FUNCTION public.enforce_claude_key_owner();--> statement-breakpoint
CREATE TRIGGER claude_key_shops_rules BEFORE INSERT OR UPDATE ON public.claude_key_shops FOR EACH ROW EXECUTE FUNCTION public.enforce_claude_key_shop();--> statement-breakpoint
CREATE TRIGGER claude_key_shops_shop_access BEFORE INSERT OR UPDATE ON public.claude_key_shops FOR EACH ROW EXECUTE FUNCTION public.enforce_shop_access();--> statement-breakpoint
CREATE TRIGGER claude_key_shops_audit AFTER INSERT OR DELETE OR UPDATE ON public.claude_key_shops FOR EACH ROW EXECUTE FUNCTION public.record_audit();--> statement-breakpoint
CREATE TRIGGER claude_key_shops_no_delete BEFORE DELETE ON public.claude_key_shops FOR EACH ROW EXECUTE FUNCTION public.block_hard_delete();--> statement-breakpoint
-- The application never reads a key's hash, never deletes, and never changes a key's shops.
REVOKE SELECT ON TABLE public.claude_keys FROM statcat_app;--> statement-breakpoint
GRANT SELECT (id, label, token_hint, made_by, all_shops, scopes, expires_at, revoked_at, revoked_by, revoke_reason, version, created_at, updated_at) ON TABLE public.claude_keys TO statcat_app;--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON TABLE public.claude_keys, public.claude_key_shops FROM statcat_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE public.claude_key_shops FROM statcat_app;

-- ProxiPilot phase: authentication and organization authorization.
--
-- * users keyed by verified OIDC (issuer, subject); memberships reference users.id
-- * legacy subject-only memberships are quarantined and only mapped when the
--   issuer is known at migration time (proxipilot.legacy_oidc_issuer)
-- * all legacy sessions are invalidated (table recreated with opaque hashes)
-- * invitations, single-use login transactions, audit events
-- * RLS (ENABLE + FORCE) on identity and membership tables, least-privilege grants
-- * last-owner invariant enforced in the database under concurrency

-- ---------------------------------------------------------------------------
-- Request-context helpers (transaction-local GUCs set by the API)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_current_user_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_current_workspace_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT NULLIF(current_setting('app.workspace_id', true), '')::uuid $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_setting(name text) RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT NULLIF(current_setting(name, true), '') $$;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- users
-- ---------------------------------------------------------------------------
CREATE TABLE "users" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "issuer" text NOT NULL,
  "subject" text NOT NULL,
  "email" text,
  "email_verified" boolean DEFAULT false NOT NULL,
  "display_name" text,
  "last_workspace_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_login_at" timestamp with time zone,
  CONSTRAINT "users_issuer_subject_present" CHECK (length("issuer") > 0 AND length("subject") > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "users_issuer_subject_uidx" ON "users" ("issuer", "subject");
--> statement-breakpoint
CREATE INDEX "users_email_lower_idx" ON "users" (lower("email"));
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_last_workspace_id_workspaces_id_fk"
  FOREIGN KEY ("last_workspace_id") REFERENCES "workspaces"("id") ON DELETE SET NULL;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- workspaces: creator, idempotent creation key, normalized slug
-- ---------------------------------------------------------------------------
ALTER TABLE "workspaces" ADD COLUMN "created_by_user_id" uuid;
--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "creation_key" text;
--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_created_by_user_id_users_id_fk"
  FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "workspaces_creator_creation_key_uidx"
  ON "workspaces" ("created_by_user_id", "creation_key")
  WHERE "creation_key" IS NOT NULL;
--> statement-breakpoint
-- NOT VALID keeps historic fixture slugs readable; every new or updated row is checked.
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_slug_format"
  CHECK ("slug" ~ '^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$') NOT VALID;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- memberships: subject-only identity -> users.id
-- ---------------------------------------------------------------------------
CREATE TABLE "legacy_subject_memberships" AS
  SELECT "id", "workspace_id", "user_subject", "role", "created_at", now() AS "quarantined_at"
  FROM "memberships";
--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "user_id" uuid;
--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "invited_by_user_id" uuid;
--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
--> statement-breakpoint
DO $$
DECLARE
  legacy_issuer text := NULLIF(current_setting('proxipilot.legacy_oidc_issuer', true), '');
  mapped integer := 0;
  dropped integer := 0;
BEGIN
  IF legacy_issuer IS NOT NULL THEN
    INSERT INTO "users" ("issuer", "subject")
      SELECT DISTINCT legacy_issuer, m."user_subject"
      FROM "memberships" m
      WHERE length(m."user_subject") > 0
    ON CONFLICT ("issuer", "subject") DO NOTHING;

    UPDATE "memberships" m
       SET "user_id" = u."id"
      FROM "users" u
     WHERE u."issuer" = legacy_issuer
       AND u."subject" = m."user_subject";
    GET DIAGNOSTICS mapped = ROW_COUNT;
  END IF;

  DELETE FROM "memberships" WHERE "user_id" IS NULL;
  GET DIAGNOSTICS dropped = ROW_COUNT;
  RAISE NOTICE 'legacy memberships mapped: %, quarantined without mapping: %', mapped, dropped;
END
$$;
--> statement-breakpoint
UPDATE "memberships" SET "role" = 'member' WHERE "role" NOT IN ('owner', 'admin', 'member');
--> statement-breakpoint
ALTER TABLE "memberships" DROP COLUMN "user_subject";
--> statement-breakpoint
ALTER TABLE "memberships" ALTER COLUMN "user_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_users_id_fk"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_invited_by_user_id_users_id_fk"
  FOREIGN KEY ("invited_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_role_valid"
  CHECK ("role" IN ('owner', 'admin', 'member'));
--> statement-breakpoint
CREATE UNIQUE INDEX "memberships_workspace_user_uidx" ON "memberships" ("workspace_id", "user_id");
--> statement-breakpoint
CREATE INDEX "memberships_user_idx" ON "memberships" ("user_id");
--> statement-breakpoint
CREATE INDEX "memberships_workspace_role_idx" ON "memberships" ("workspace_id", "role");
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- sessions: recreated (invalidates every legacy, subject-only session)
-- ---------------------------------------------------------------------------
DROP TABLE "sessions";
--> statement-breakpoint
CREATE TABLE "sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "token_hash" text NOT NULL,
  "user_id" uuid NOT NULL,
  "remember" boolean DEFAULT false NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "idle_expires_at" timestamp with time zone NOT NULL,
  "absolute_expires_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone,
  "revoked_reason" text,
  CONSTRAINT "sessions_token_hash_unique" UNIQUE ("token_hash"),
  CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX "sessions_user_idx" ON "sessions" ("user_id");
--> statement-breakpoint
CREATE INDEX "sessions_absolute_expires_idx" ON "sessions" ("absolute_expires_at");
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- login_transactions: single-use, short-lived, encrypted OIDC state
-- ---------------------------------------------------------------------------
CREATE TABLE "login_transactions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "handle_hash" text NOT NULL,
  "payload_enc" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "consumed_at" timestamp with time zone,
  CONSTRAINT "login_transactions_handle_hash_unique" UNIQUE ("handle_hash")
);
--> statement-breakpoint
CREATE INDEX "login_transactions_expires_idx" ON "login_transactions" ("expires_at");
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- workspace_invitations
-- ---------------------------------------------------------------------------
CREATE TABLE "workspace_invitations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL,
  "email" text NOT NULL,
  "role" text NOT NULL,
  "token_hash" text NOT NULL,
  "invited_by_user_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "accepted_at" timestamp with time zone,
  "accepted_by_user_id" uuid,
  "revoked_at" timestamp with time zone,
  "revoked_by_user_id" uuid,
  CONSTRAINT "workspace_invitations_token_hash_unique" UNIQUE ("token_hash"),
  CONSTRAINT "workspace_invitations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE,
  CONSTRAINT "workspace_invitations_invited_by_user_id_users_id_fk" FOREIGN KEY ("invited_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL,
  CONSTRAINT "workspace_invitations_accepted_by_user_id_users_id_fk" FOREIGN KEY ("accepted_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL,
  CONSTRAINT "workspace_invitations_revoked_by_user_id_users_id_fk" FOREIGN KEY ("revoked_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL,
  CONSTRAINT "workspace_invitations_role_valid" CHECK ("role" IN ('admin', 'member')),
  CONSTRAINT "workspace_invitations_email_normalized" CHECK ("email" = lower("email") AND position('@' in "email") > 1),
  CONSTRAINT "workspace_invitations_single_outcome" CHECK (NOT ("accepted_at" IS NOT NULL AND "revoked_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_invitations_pending_email_uidx"
  ON "workspace_invitations" ("workspace_id", "email")
  WHERE "accepted_at" IS NULL AND "revoked_at" IS NULL;
--> statement-breakpoint
CREATE INDEX "workspace_invitations_ws_created_idx" ON "workspace_invitations" ("workspace_id", "created_at");
--> statement-breakpoint
CREATE INDEX "workspace_invitations_email_pending_idx"
  ON "workspace_invitations" ("email")
  WHERE "accepted_at" IS NULL AND "revoked_at" IS NULL;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- audit_events
-- ---------------------------------------------------------------------------
CREATE TABLE "audit_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid,
  "actor_user_id" uuid,
  "action" text NOT NULL,
  "target_type" text,
  "target_id" text,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "request_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "audit_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE,
  CONSTRAINT "audit_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX "audit_events_ws_created_idx" ON "audit_events" ("workspace_id", "created_at");
--> statement-breakpoint
CREATE INDEX "audit_events_actor_idx" ON "audit_events" ("actor_user_id");
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- realtime_workspace_members: RLS-free projection of (workspace, user) access
-- used by sealed Neon Realtime queries; maintained only by trigger.
-- ---------------------------------------------------------------------------
CREATE TABLE "realtime_workspace_members" (
  "workspace_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  CONSTRAINT "realtime_workspace_members_pk" PRIMARY KEY ("workspace_id", "user_id"),
  CONSTRAINT "realtime_workspace_members_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE,
  CONSTRAINT "realtime_workspace_members_user_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO "realtime_workspace_members" ("workspace_id", "user_id")
  SELECT "workspace_id", "user_id" FROM "memberships"
  ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Membership triggers
-- ---------------------------------------------------------------------------
-- Serialize every membership change per workspace and freeze identity columns.
CREATE OR REPLACE FUNCTION memberships_before_change() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  target_ws uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.workspace_id ELSE NEW.workspace_id END;
BEGIN
  PERFORM 1 FROM "workspaces" WHERE "id" = target_ws FOR UPDATE;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'membership workspace and user are immutable'
        USING ERRCODE = '23514', CONSTRAINT = 'memberships_identity_immutable';
    END IF;
    NEW.updated_at := now();
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "memberships_before_change"
  BEFORE INSERT OR UPDATE OR DELETE ON "memberships"
  FOR EACH ROW EXECUTE FUNCTION memberships_before_change();
--> statement-breakpoint

-- At commit, any workspace touched by an owner demotion/removal must still have an owner.
CREATE OR REPLACE FUNCTION memberships_require_owner() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF OLD.role <> 'owner' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.role = 'owner' THEN
    RETURN NULL;
  END IF;
  -- Workspace itself deleted (cascade): nothing to protect.
  IF NOT EXISTS (SELECT 1 FROM "workspaces" WHERE "id" = OLD.workspace_id) THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "memberships"
     WHERE "workspace_id" = OLD.workspace_id AND "role" = 'owner'
  ) THEN
    RAISE EXCEPTION 'workspace must keep at least one owner'
      USING ERRCODE = '23514', CONSTRAINT = 'memberships_last_owner';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "memberships_last_owner"
  AFTER UPDATE OR DELETE ON "memberships"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION memberships_require_owner();
--> statement-breakpoint

-- Keep the realtime access projection in step with memberships. SECURITY DEFINER
-- so the runtime role needs no write grant on the projection.
CREATE OR REPLACE FUNCTION memberships_sync_realtime_access() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM "realtime_workspace_members"
     WHERE "workspace_id" = OLD.workspace_id AND "user_id" = OLD.user_id;
    RETURN NULL;
  END IF;
  INSERT INTO "realtime_workspace_members" ("workspace_id", "user_id")
    VALUES (NEW.workspace_id, NEW.user_id)
    ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION memberships_sync_realtime_access() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "memberships_sync_realtime_access"
  AFTER INSERT OR DELETE ON "memberships"
  FOR EACH ROW EXECUTE FUNCTION memberships_sync_realtime_access();
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Row-Level Security
-- ---------------------------------------------------------------------------
ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "users" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "users_select" ON "users" FOR SELECT TO PUBLIC USING (
  "id" = app_current_user_id()
  OR ("issuer" = app_setting('app.oidc_issuer') AND "subject" = app_setting('app.oidc_subject'))
  OR EXISTS (
    SELECT 1 FROM "memberships" m
     WHERE m."user_id" = "users"."id"
       AND m."workspace_id" = app_current_workspace_id()
  )
);
--> statement-breakpoint
CREATE POLICY "users_insert" ON "users" FOR INSERT TO PUBLIC WITH CHECK (
  "issuer" = app_setting('app.oidc_issuer') AND "subject" = app_setting('app.oidc_subject')
);
--> statement-breakpoint
CREATE POLICY "users_update" ON "users" FOR UPDATE TO PUBLIC
  USING (
    "id" = app_current_user_id()
    OR ("issuer" = app_setting('app.oidc_issuer') AND "subject" = app_setting('app.oidc_subject'))
  )
  WITH CHECK (
    "id" = app_current_user_id()
    OR ("issuer" = app_setting('app.oidc_issuer') AND "subject" = app_setting('app.oidc_subject'))
  );
--> statement-breakpoint

ALTER TABLE "memberships" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "memberships" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "memberships_select" ON "memberships" FOR SELECT TO PUBLIC USING (
  "user_id" = app_current_user_id() OR "workspace_id" = app_current_workspace_id()
);
--> statement-breakpoint
CREATE POLICY "memberships_insert" ON "memberships" FOR INSERT TO PUBLIC
  WITH CHECK ("workspace_id" = app_current_workspace_id());
--> statement-breakpoint
CREATE POLICY "memberships_update" ON "memberships" FOR UPDATE TO PUBLIC
  USING ("workspace_id" = app_current_workspace_id())
  WITH CHECK ("workspace_id" = app_current_workspace_id());
--> statement-breakpoint
CREATE POLICY "memberships_delete" ON "memberships" FOR DELETE TO PUBLIC
  USING ("workspace_id" = app_current_workspace_id());
--> statement-breakpoint

ALTER TABLE "workspace_invitations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "workspace_invitations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_invitations_select" ON "workspace_invitations" FOR SELECT TO PUBLIC USING (
  "workspace_id" = app_current_workspace_id()
  OR "token_hash" = app_setting('app.invitation_token_hash')
  OR "email" = app_setting('app.verified_email')
);
--> statement-breakpoint
CREATE POLICY "workspace_invitations_insert" ON "workspace_invitations" FOR INSERT TO PUBLIC
  WITH CHECK ("workspace_id" = app_current_workspace_id());
--> statement-breakpoint
CREATE POLICY "workspace_invitations_update" ON "workspace_invitations" FOR UPDATE TO PUBLIC
  USING ("workspace_id" = app_current_workspace_id())
  WITH CHECK ("workspace_id" = app_current_workspace_id());
--> statement-breakpoint

ALTER TABLE "workspaces" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "workspaces" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspaces_select" ON "workspaces" FOR SELECT TO PUBLIC USING (
  "id" = app_current_workspace_id()
  OR EXISTS (
    SELECT 1 FROM "memberships" m
     WHERE m."workspace_id" = "workspaces"."id"
       AND m."user_id" = app_current_user_id()
  )
  OR EXISTS (
    SELECT 1 FROM "workspace_invitations" i
     WHERE i."workspace_id" = "workspaces"."id"
       AND i."accepted_at" IS NULL
       AND i."revoked_at" IS NULL
       AND (
         i."token_hash" = app_setting('app.invitation_token_hash')
         OR i."email" = app_setting('app.verified_email')
       )
  )
);
--> statement-breakpoint
CREATE POLICY "workspaces_insert" ON "workspaces" FOR INSERT TO PUBLIC WITH CHECK (
  "id" = app_current_workspace_id() AND "created_by_user_id" = app_current_user_id()
);
--> statement-breakpoint
CREATE POLICY "workspaces_update" ON "workspaces" FOR UPDATE TO PUBLIC
  USING ("id" = app_current_workspace_id())
  WITH CHECK ("id" = app_current_workspace_id());
--> statement-breakpoint

ALTER TABLE "audit_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "audit_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "audit_events_select" ON "audit_events" FOR SELECT TO PUBLIC
  USING ("workspace_id" = app_current_workspace_id());
--> statement-breakpoint
CREATE POLICY "audit_events_insert" ON "audit_events" FOR INSERT TO PUBLIC WITH CHECK (
  "workspace_id" = app_current_workspace_id()
  OR ("workspace_id" IS NULL AND "actor_user_id" = app_current_user_id())
);
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Least-privilege grants for the runtime role
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  app_role record;
BEGIN
  SELECT rolsuper, rolbypassrls INTO app_role FROM pg_roles WHERE rolname = 'proxipilot_app';
  IF NOT FOUND THEN
    RAISE NOTICE 'proxipilot_app role not present; skipping runtime grants';
    RETURN;
  END IF;
  IF app_role.rolsuper OR app_role.rolbypassrls THEN
    RAISE EXCEPTION 'proxipilot_app must be NOSUPERUSER NOBYPASSRLS';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_tables
     WHERE schemaname = 'public'
       AND tableowner = 'proxipilot_app'
  ) THEN
    RAISE EXCEPTION 'proxipilot_app must not own application tables';
  END IF;

  REVOKE ALL ON "users", "workspaces", "memberships", "workspace_invitations",
                "sessions", "login_transactions", "audit_events",
                "legacy_subject_memberships", "realtime_workspace_members"
    FROM proxipilot_app;

  GRANT SELECT, INSERT, UPDATE ON "users" TO proxipilot_app;
  GRANT SELECT, INSERT, UPDATE ON "workspaces" TO proxipilot_app;
  GRANT SELECT, INSERT, UPDATE, DELETE ON "memberships" TO proxipilot_app;
  GRANT SELECT, INSERT, UPDATE ON "workspace_invitations" TO proxipilot_app;
  GRANT SELECT, INSERT, UPDATE, DELETE ON "sessions" TO proxipilot_app;
  GRANT SELECT, INSERT, UPDATE, DELETE ON "login_transactions" TO proxipilot_app;
  GRANT SELECT, INSERT ON "audit_events" TO proxipilot_app;
  GRANT SELECT ON "realtime_workspace_members" TO proxipilot_app;
END
$$;

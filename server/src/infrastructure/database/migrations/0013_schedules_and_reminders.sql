-- 0013_schedules_and_reminders.sql
-- Additive multi-tenant scheduling, recurrence exceptions, proactive proposals,
-- durable reminder delivery jobs, recipient-scoped notification inbox,
-- user preferences, and idempotent command receipts with FORCE RLS.

/* ==========================================================================
 * 1. USER SCHEDULE PREFERENCES (per workspace + user)
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "schedule_preferences" (
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "default_timezone" text NOT NULL DEFAULT 'Asia/Kolkata',
  "default_meeting_duration_minutes" integer NOT NULL DEFAULT 30 CHECK ("default_meeting_duration_minutes" BETWEEN 5 AND 480),
  "default_reminder_offset_minutes" integer NOT NULL DEFAULT 15 CHECK ("default_reminder_offset_minutes" BETWEEN 0 AND 43200),
  "default_deadline_reminder_time" text NOT NULL DEFAULT '09:00',
  "proactive_suggestions_enabled" boolean NOT NULL DEFAULT true,
  "in_app_reminders_enabled" boolean NOT NULL DEFAULT true,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("workspace_id", "user_id")
);
--> statement-breakpoint

/* ==========================================================================
 * 2. SCHEDULE ENTRIES / SERIES
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "schedule_entries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "owner_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "creator_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "title" text NOT NULL,
  "notes" text,
  "category_key" text NOT NULL DEFAULT 'client-meeting',
  "category_label" text NOT NULL DEFAULT 'Client Calls',
  "event_kind" text NOT NULL DEFAULT 'meeting'
    CHECK ("event_kind" IN ('meeting', 'reminder', 'deadline', 'dispatch', 'task', 'custom')),
  "platform_key" text NOT NULL DEFAULT 'meet',
  "privacy" text NOT NULL DEFAULT 'private'
    CHECK ("privacy" IN ('private', 'workspace_shared')),
  "status" text NOT NULL DEFAULT 'confirmed'
    CHECK ("status" IN ('confirmed', 'completed', 'cancelled')),
  "is_blocking" boolean NOT NULL DEFAULT true,
  "all_day" boolean NOT NULL DEFAULT false,
  "date_only" boolean NOT NULL DEFAULT false,
  "start_at" timestamptz,
  "end_at" timestamptz,
  "local_start_date" date NOT NULL,
  "local_end_date" date,
  "local_start_time" text,
  "duration_minutes" integer CHECK ("duration_minutes" IS NULL OR ("duration_minutes" >= 0 AND "duration_minutes" <= 1440)),
  "timezone" text NOT NULL DEFAULT 'Asia/Kolkata',
  "rrule" text,
  "rrule_until" timestamptz,
  "rrule_count" integer CHECK ("rrule_count" IS NULL OR "rrule_count" BETWEEN 1 AND 730),
  "location" text,
  "meeting_link" text,
  "client_label" text,
  "source_kind" text,
  "source_id" text,
  "source_version" text,
  "source_locator" text,
  "origin" text NOT NULL DEFAULT 'manual'
    CHECK ("origin" IN ('manual', 'chat_explicit', 'chat_inferred', 'document_po', 'document_rfq', 'document_other', 'quotation', 'legacy_import')),
  "obligation_fingerprint" text,
  "version" integer NOT NULL DEFAULT 1,
  "reminder_enabled" boolean NOT NULL DEFAULT true,
  "reminder_rules_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "horizon_expanded_until" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "completed_at" timestamptz,
  "cancelled_at" timestamptz
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "schedule_entries_ws_owner_range_idx"
  ON "schedule_entries" ("workspace_id", "owner_user_id", "status", "start_at", "end_at");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "schedule_entries_ws_privacy_range_idx"
  ON "schedule_entries" ("workspace_id", "privacy", "status", "local_start_date", "start_at");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "schedule_entries_ws_rrule_horizon_idx"
  ON "schedule_entries" ("workspace_id", "status", "horizon_expanded_until")
  WHERE "rrule" IS NOT NULL AND "status" = 'confirmed';
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "schedule_entries_ws_owner_fp_idx"
  ON "schedule_entries" ("workspace_id", "owner_user_id", "obligation_fingerprint")
  WHERE "obligation_fingerprint" IS NOT NULL AND "status" != 'cancelled';
--> statement-breakpoint

/* ==========================================================================
 * 3. OCCURRENCE OVERRIDES & PARTICIPANTS
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "schedule_occurrence_overrides" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "entry_id" uuid NOT NULL REFERENCES "schedule_entries"("id") ON DELETE CASCADE,
  "occurrence_key" text NOT NULL,
  "override_status" text NOT NULL CHECK ("override_status" IN ('modified', 'cancelled', 'completed')),
  "revised_title" text,
  "revised_notes" text,
  "revised_start_at" timestamptz,
  "revised_end_at" timestamptz,
  "revised_local_date" date,
  "revised_local_time" text,
  "revised_duration_minutes" integer,
  "revised_timezone" text,
  "revised_location" text,
  "revised_meeting_link" text,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("workspace_id", "entry_id", "occurrence_key")
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "schedule_occ_overrides_entry_idx"
  ON "schedule_occurrence_overrides" ("workspace_id", "entry_id");
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "schedule_participants" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "entry_id" uuid NOT NULL REFERENCES "schedule_entries"("id") ON DELETE CASCADE,
  "member_user_id" uuid REFERENCES "users"("id") ON DELETE CASCADE,
  "display_label" text NOT NULL,
  "access_role" text NOT NULL DEFAULT 'label_only'
    CHECK ("access_role" IN ('owner', 'editor', 'viewer', 'label_only')),
  "created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "schedule_participants_entry_idx"
  ON "schedule_participants" ("workspace_id", "entry_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "schedule_participants_member_idx"
  ON "schedule_participants" ("workspace_id", "member_user_id")
  WHERE "member_user_id" IS NOT NULL;
--> statement-breakpoint

/* ==========================================================================
 * 4. PROACTIVE & CLARIFICATION PROPOSALS
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "schedule_proposals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "actor_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "thread_id" uuid REFERENCES "conversation_threads"("id") ON DELETE SET NULL,
  "originating_turn_id" uuid REFERENCES "conversation_turns"("id") ON DELETE SET NULL,
  "intent" text NOT NULL,
  "origin" text NOT NULL,
  "state" text NOT NULL DEFAULT 'pending_consent'
    CHECK ("state" IN ('awaiting_details', 'pending_consent', 'accepted', 'dismissed', 'expired', 'superseded')),
  "reason_summary" text NOT NULL,
  "candidate_json" jsonb NOT NULL,
  "missing_fields_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "source_ref_json" jsonb,
  "evidence_version" text,
  "fingerprint" text NOT NULL,
  "revision" integer NOT NULL DEFAULT 1,
  "accepted_entry_id" uuid REFERENCES "schedule_entries"("id") ON DELETE SET NULL,
  "expires_at" timestamptz NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "schedule_proposals_actor_state_idx"
  ON "schedule_proposals" ("workspace_id", "actor_user_id", "state", "expires_at");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "schedule_proposals_fp_idx"
  ON "schedule_proposals" ("workspace_id", "actor_user_id", "fingerprint", "state");
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "schedule_proposals_active_fp_uidx"
  ON "schedule_proposals" ("workspace_id", "actor_user_id", "fingerprint")
  WHERE "state" IN ('awaiting_details', 'pending_consent');
--> statement-breakpoint

/* ==========================================================================
 * 5. DURABLE REMINDER DELIVERY JOBS (POSTGRESQL LEASE QUEUE)
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "schedule_reminder_jobs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "entry_id" uuid NOT NULL REFERENCES "schedule_entries"("id") ON DELETE CASCADE,
  "occurrence_key" text NOT NULL,
  "recipient_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "entry_version" integer NOT NULL,
  "rule_key" text NOT NULL,
  "channel" text NOT NULL DEFAULT 'in_app' CHECK ("channel" IN ('in_app')),
  "scheduled_for" timestamptz NOT NULL,
  "event_start_at" timestamptz,
  "event_local_date" date,
  "status" text NOT NULL DEFAULT 'pending'
    CHECK ("status" IN ('pending', 'claimed', 'delivered', 'superseded', 'cancelled', 'failed', 'dead')),
  "attempts" integer NOT NULL DEFAULT 0,
  "max_attempts" integer NOT NULL DEFAULT 5,
  "lease_owner" text,
  "lease_expires_at" timestamptz,
  "fencing_token" bigint NOT NULL DEFAULT 0,
  "last_error" text,
  "delivered_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("workspace_id", "entry_id", "occurrence_key", "recipient_user_id", "rule_key", "entry_version")
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "schedule_reminder_jobs_claim_idx"
  ON "schedule_reminder_jobs" ("status", "scheduled_for")
  WHERE "status" IN ('pending', 'claimed', 'failed');
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "schedule_reminder_jobs_recipient_idx"
  ON "schedule_reminder_jobs" ("workspace_id", "recipient_user_id", "status", "scheduled_for");
--> statement-breakpoint

/* ==========================================================================
 * 6. RECIPIENT-SCOPED IN-APP NOTIFICATION INBOX
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "schedule_notifications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "recipient_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "entry_id" uuid REFERENCES "schedule_entries"("id") ON DELETE SET NULL,
  "occurrence_key" text NOT NULL,
  "job_id" uuid REFERENCES "schedule_reminder_jobs"("id") ON DELETE SET NULL,
  "delivery_key" text NOT NULL,
  "channel" text NOT NULL DEFAULT 'in_app',
  "title" text NOT NULL,
  "body" text NOT NULL,
  "scheduled_for" timestamptz NOT NULL,
  "event_start_at" timestamptz,
  "event_local_date" date,
  "timezone" text NOT NULL DEFAULT 'Asia/Kolkata',
  "kind" text NOT NULL DEFAULT 'reminder' CHECK ("kind" IN ('reminder', 'snoozed', 'missed')),
  "read_at" timestamptz,
  "dismissed_at" timestamptz,
  "snoozed_until" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("workspace_id", "recipient_user_id", "delivery_key")
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "schedule_notifications_inbox_idx"
  ON "schedule_notifications" ("workspace_id", "recipient_user_id", "created_at" DESC);
--> statement-breakpoint

/* ==========================================================================
 * 7. IDEMPOTENT COMMAND RECEIPTS
 * ========================================================================== */

CREATE TABLE IF NOT EXISTS "schedule_command_receipts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "actor_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "operation" text NOT NULL,
  "request_key" text NOT NULL,
  "payload_hash" text NOT NULL,
  "resource_type" text NOT NULL,
  "resource_id" uuid,
  "resource_revision" integer,
  "result_json" jsonb NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("workspace_id", "actor_user_id", "operation", "request_key")
);
--> statement-breakpoint

/* ==========================================================================
 * 8. FAIL-CLOSED ROW LEVEL SECURITY & LEAST-PRIVILEGE ROLE GRANTS
 * ========================================================================== */

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'schedule_preferences',
    'schedule_entries',
    'schedule_occurrence_overrides',
    'schedule_participants',
    'schedule_proposals',
    'schedule_reminder_jobs',
    'schedule_notifications',
    'schedule_command_receipts'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL TO PUBLIC USING (current_setting(''app.system_worker'', true) = ''true'' OR workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid) WITH CHECK (current_setting(''app.system_worker'', true) = ''true'' OR workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid)',
      t || '_tenant_isolation', t);
  END LOOP;
END
$$;
--> statement-breakpoint

DO $$
DECLARE
  app_role record;
  t text;
BEGIN
  SELECT rolsuper, rolbypassrls INTO app_role FROM pg_roles WHERE rolname = 'proxipilot_app';
  IF NOT FOUND THEN
    RAISE NOTICE 'proxipilot_app role not present; skipping 0013 grants';
    RETURN;
  END IF;
  IF app_role.rolsuper OR app_role.rolbypassrls THEN
    RAISE EXCEPTION 'proxipilot_app must be NOSUPERUSER NOBYPASSRLS';
  END IF;
  FOREACH t IN ARRAY ARRAY[
    'schedule_preferences',
    'schedule_entries',
    'schedule_occurrence_overrides',
    'schedule_participants',
    'schedule_proposals',
    'schedule_reminder_jobs',
    'schedule_notifications',
    'schedule_command_receipts'
  ] LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO proxipilot_app', t);
  END LOOP;
END
$$;

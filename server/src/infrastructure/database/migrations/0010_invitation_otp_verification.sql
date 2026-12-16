-- Add email OTP verification, brute-force lockout counters, and delivery tracking
-- to workspace invitations so stolen invite links cannot be accepted without
-- verified inbox ownership.

ALTER TABLE "workspace_invitations"
  ADD COLUMN IF NOT EXISTS "otp_hash" text,
  ADD COLUMN IF NOT EXISTS "otp_expires_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "otp_attempts" integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "otp_sent_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "otp_verified_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "last_sent_at" timestamp with time zone NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS "delivery_channel" text NOT NULL DEFAULT 'email';
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'workspace_invitations_otp_attempts_nonnegative'
  ) THEN
    ALTER TABLE "workspace_invitations"
      ADD CONSTRAINT "workspace_invitations_otp_attempts_nonnegative"
      CHECK ("otp_attempts" >= 0);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'workspace_invitations_delivery_channel_valid'
  ) THEN
    ALTER TABLE "workspace_invitations"
      ADD CONSTRAINT "workspace_invitations_delivery_channel_valid"
      CHECK ("delivery_channel" IN ('email', 'dev_log'));
  END IF;
END
$$;

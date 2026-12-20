-- Safe rollback for 0013_schedules_and_reminders.sql
-- Removes additive scheduling tables without affecting 0000-0012 tables or data.

DROP TABLE IF EXISTS "schedule_command_receipts";
DROP TABLE IF EXISTS "schedule_notifications";
DROP TABLE IF EXISTS "schedule_reminder_jobs";
DROP TABLE IF EXISTS "schedule_proposals";
DROP TABLE IF EXISTS "schedule_participants";
DROP TABLE IF EXISTS "schedule_occurrence_overrides";
DROP TABLE IF EXISTS "schedule_entries";
DROP TABLE IF EXISTS "schedule_preferences";

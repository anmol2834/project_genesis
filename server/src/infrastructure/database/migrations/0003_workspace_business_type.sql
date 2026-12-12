-- Business model of the organization behind a workspace. It decides which
-- knowledge the workspace collects (product catalog vs. service offerings) and
-- how that knowledge is retrieved. Existing workspaces stay NULL until an owner
-- or admin picks one; new workspaces must set it at creation (API-enforced).
ALTER TABLE "workspaces" ADD COLUMN "business_type" text;
--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_business_type_check"
  CHECK ("business_type" IS NULL OR "business_type" IN ('product', 'service', 'hybrid'));

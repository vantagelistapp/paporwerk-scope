ALTER TABLE "organizations" ADD COLUMN "first_subscribed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "last_checkout_session_id" text;--> statement-breakpoint
ALTER TABLE "password_resets" ADD COLUMN "issued_by" uuid;--> statement-breakpoint
ALTER TABLE "password_resets" ADD COLUMN "issued_org_id" uuid;--> statement-breakpoint
ALTER TABLE "transcripts" ADD COLUMN "created_by" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "last_org_id" uuid;--> statement-breakpoint
ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_issued_by_users_id_fk" FOREIGN KEY ("issued_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_issued_org_id_organizations_id_fk" FOREIGN KEY ("issued_org_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcripts" ADD CONSTRAINT "transcripts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_last_org_id_organizations_id_fk" FOREIGN KEY ("last_org_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Backfill: transcripts made from a recording belong to the recording's author.
UPDATE "transcripts" t SET "created_by" = r."created_by" FROM "recordings" r WHERE t."recording_id" = r."id" AND t."created_by" IS NULL;--> statement-breakpoint
-- Backfill: orgs that already had a subscription have used their free trial.
UPDATE "organizations" SET "first_subscribed_at" = COALESCE("subscription_synced_at", "created_at") WHERE "stripe_subscription_id" IS NOT NULL AND "first_subscribed_at" IS NULL;

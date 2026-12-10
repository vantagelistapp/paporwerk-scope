CREATE TABLE "ai_draft_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"walkthrough_id" uuid,
	"status" text DEFAULT 'queued' NOT NULL,
	"requested_mode" text DEFAULT 'rules' NOT NULL,
	"engine" text,
	"fallback_reason" text,
	"include_photos" boolean DEFAULT false NOT NULL,
	"estimate_micros" bigint DEFAULT 0 NOT NULL,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"progress" jsonb,
	"summary" jsonb,
	"error" text,
	"created_by" uuid,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "ai_drafting_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "scope_items" ADD COLUMN "draft_run_id" uuid;--> statement-breakpoint
ALTER TABLE "scope_items" ADD COLUMN "draft_confidence" numeric(4, 3);--> statement-breakpoint
ALTER TABLE "ai_draft_runs" ADD CONSTRAINT "ai_draft_runs_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_draft_runs" ADD CONSTRAINT "ai_draft_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_draft_runs" ADD CONSTRAINT "ai_draft_runs_walkthrough_id_walkthroughs_id_fk" FOREIGN KEY ("walkthrough_id") REFERENCES "public"."walkthroughs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_draft_runs" ADD CONSTRAINT "ai_draft_runs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_draft_runs_project_idx" ON "ai_draft_runs" USING btree ("org_id","project_id","created_at");--> statement-breakpoint
ALTER TABLE "scope_items" ADD CONSTRAINT "scope_items_draft_run_id_ai_draft_runs_id_fk" FOREIGN KEY ("draft_run_id") REFERENCES "public"."ai_draft_runs"("id") ON DELETE set null ON UPDATE no action;
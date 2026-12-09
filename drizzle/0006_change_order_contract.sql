CREATE TABLE "contract_baselines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"document_id" uuid,
	"revision_id" uuid,
	"revision_code" text,
	"source" text DEFAULT 'approved' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"items" jsonb NOT NULL,
	"settings" jsonb NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"subtotal" numeric(14, 4) DEFAULT '0' NOT NULL,
	"discount" numeric(14, 4) DEFAULT '0' NOT NULL,
	"tax" numeric(14, 4) DEFAULT '0' NOT NULL,
	"total" numeric(14, 4) DEFAULT '0' NOT NULL,
	"priced_count" integer DEFAULT 0 NOT NULL,
	"item_count" integer DEFAULT 0 NOT NULL,
	"signed_at" timestamp with time zone,
	"captured_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "change_orders" ADD COLUMN "sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "change_orders" ADD COLUMN "approval_method" text;--> statement-breakpoint
ALTER TABLE "change_orders" ADD COLUMN "approval_note" text;--> statement-breakpoint
ALTER TABLE "change_orders" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "change_orders" ADD COLUMN "approved_by" uuid;--> statement-breakpoint
ALTER TABLE "change_orders" ADD COLUMN "approved_subtotal" numeric(14, 4);--> statement-breakpoint
ALTER TABLE "change_orders" ADD COLUMN "approved_tax" numeric(14, 4);--> statement-breakpoint
ALTER TABLE "change_orders" ADD COLUMN "approved_total" numeric(14, 4);--> statement-breakpoint
ALTER TABLE "change_orders" ADD COLUMN "declined_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "change_orders" ADD COLUMN "void_reason" text;--> statement-breakpoint
ALTER TABLE "change_orders" ADD COLUMN "voided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "change_orders" ADD COLUMN "voided_by" uuid;--> statement-breakpoint
ALTER TABLE "scope_items" ADD COLUMN "co_change" text;--> statement-breakpoint
ALTER TABLE "scope_items" ADD COLUMN "source_item_id" uuid;--> statement-breakpoint
ALTER TABLE "scope_items" ADD COLUMN "baseline_quantity" numeric(14, 4);--> statement-breakpoint
ALTER TABLE "contract_baselines" ADD CONSTRAINT "contract_baselines_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_baselines" ADD CONSTRAINT "contract_baselines_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_baselines" ADD CONSTRAINT "contract_baselines_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_baselines" ADD CONSTRAINT "contract_baselines_revision_id_document_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."document_revisions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_baselines" ADD CONSTRAINT "contract_baselines_captured_by_users_id_fk" FOREIGN KEY ("captured_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contract_baselines_project_idx" ON "contract_baselines" USING btree ("org_id","project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "contract_baselines_active_uq" ON "contract_baselines" USING btree ("project_id") WHERE status = 'active';--> statement-breakpoint
ALTER TABLE "change_orders" ADD CONSTRAINT "change_orders_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_orders" ADD CONSTRAINT "change_orders_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
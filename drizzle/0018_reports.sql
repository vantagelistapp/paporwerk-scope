CREATE INDEX "change_orders_org_status_idx" ON "change_orders" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "documents_org_kind_idx" ON "documents" USING btree ("org_id","kind");--> statement-breakpoint
CREATE INDEX "invoice_payments_org_received_idx" ON "invoice_payments" USING btree ("org_id","received_on");--> statement-breakpoint
CREATE INDEX "invoices_org_issue_idx" ON "invoices" USING btree ("org_id","issue_date");--> statement-breakpoint
CREATE INDEX "measurements_org_created_idx" ON "measurements" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "photos_org_captured_idx" ON "photos" USING btree ("org_id","captured_at");--> statement-breakpoint
CREATE INDEX "recordings_org_recorded_idx" ON "recordings" USING btree ("org_id","recorded_at");--> statement-breakpoint
CREATE INDEX "share_links_revision_idx" ON "share_links" USING btree ("revision_id");--> statement-breakpoint
CREATE INDEX "transcripts_org_created_idx" ON "transcripts" USING btree ("org_id","created_at");
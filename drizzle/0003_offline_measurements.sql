ALTER TABLE "measurements" ADD COLUMN "client_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "measurements_client_uq" ON "measurements" USING btree ("org_id","client_id");
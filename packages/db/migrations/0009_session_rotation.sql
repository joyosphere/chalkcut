SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "device_sessions" ADD COLUMN "pending_credential_hash" text;--> statement-breakpoint
ALTER TABLE "device_sessions" ADD COLUMN "pending_token_hash" text;--> statement-breakpoint
ALTER TABLE "device_sessions" ADD COLUMN "rotation_nonce" text;--> statement-breakpoint
CREATE UNIQUE INDEX "device_sessions_pending_credential_unique" ON "device_sessions" USING btree ("pending_credential_hash") WHERE "device_sessions"."pending_credential_hash" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "device_sessions_pending_token_unique" ON "device_sessions" USING btree ("pending_token_hash") WHERE "device_sessions"."pending_token_hash" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "device_sessions" ADD CONSTRAINT "device_sessions_rotation_check" CHECK (
    ROW("device_sessions"."pending_credential_hash", "device_sessions"."pending_token_hash", "device_sessions"."rotation_nonce") IS NULL OR (
      ROW("device_sessions"."pending_credential_hash", "device_sessions"."pending_token_hash", "device_sessions"."rotation_nonce") IS NOT NULL
      AND "device_sessions"."pending_credential_hash" COLLATE "C" ~ '^[0-9a-f]{64}$'
      AND "device_sessions"."pending_token_hash" COLLATE "C" ~ '^[0-9a-f]{64}$'
      AND "device_sessions"."rotation_nonce" COLLATE "C" ~ '^[0-9a-f]{64}$'
      AND "device_sessions"."pending_credential_hash" <> "device_sessions"."credential_hash"
      AND "device_sessions"."pending_token_hash" <> "device_sessions"."credential_hash"
      AND "device_sessions"."pending_token_hash" <> "device_sessions"."pending_credential_hash"));

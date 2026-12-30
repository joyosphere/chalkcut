SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "device_session_links" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"device_session_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_sessions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"credential_hash" text NOT NULL,
	"authenticated_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "device_sessions_credential_hash_unique" UNIQUE("credential_hash"),
	CONSTRAINT "device_sessions_id_user_id_unique" UNIQUE("id","user_id"),
	CONSTRAINT "device_sessions_uuidv7_check" CHECK (uuid_extract_version("device_sessions"."id") IS NOT DISTINCT FROM 7),
	CONSTRAINT "device_sessions_credential_check" CHECK ("device_sessions"."credential_hash" COLLATE "C" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "device_sessions_activity_check" CHECK (isfinite("device_sessions"."authenticated_at") AND isfinite("device_sessions"."last_used_at")
    AND "device_sessions"."last_used_at" >= "device_sessions"."authenticated_at"),
	CONSTRAINT "device_sessions_revocation_check" CHECK ("device_sessions"."revoked_at" IS NULL OR
    (isfinite("device_sessions"."revoked_at") AND "device_sessions"."revoked_at" >= "device_sessions"."last_used_at"))
);
--> statement-breakpoint
ALTER TABLE "device_sessions" ADD CONSTRAINT "device_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_token_hash_user_id_unique" UNIQUE("token_hash","user_id");--> statement-breakpoint
ALTER TABLE "device_session_links" ADD CONSTRAINT "device_session_links_session_fk" FOREIGN KEY ("token_hash","user_id") REFERENCES "public"."sessions"("token_hash","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_session_links" ADD CONSTRAINT "device_session_links_device_fk" FOREIGN KEY ("device_session_id","user_id") REFERENCES "public"."device_sessions"("id","user_id") ON DELETE no action ON UPDATE no action;
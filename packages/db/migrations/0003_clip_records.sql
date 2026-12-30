-- Even a reader can delay ALTER and queue registrations behind it. Timeout rolls back the migration.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "clip_objects" (
	"key" text PRIMARY KEY NOT NULL,
	"clip_id" text NOT NULL,
	"part" text,
	"stored_at" timestamp with time zone NOT NULL,
	CONSTRAINT "clip_objects_clip_id_part_unique" UNIQUE("clip_id","part"),
	CONSTRAINT "clip_objects_key_check" CHECK ("clip_objects"."key" ~ '\S'),
	CONSTRAINT "clip_objects_part_check" CHECK ("clip_objects"."part" IN ('thumbnail', 'original'))
);
--> statement-breakpoint
CREATE TABLE "clips" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid,
	"gym_id" integer,
	"sticker_code" text,
	"captured_at" timestamp with time zone,
	"blocked_reason" text,
	CONSTRAINT "clips_id_check" CHECK ("clips"."id" ~ '\S'),
	CONSTRAINT "clips_blocked_reason_check" CHECK ("clips"."blocked_reason"
    IN ('invalid_evidence', 'key_conflict', 'unattributed', 'evidence_mismatch')),
	CONSTRAINT "clips_attributed_check" CHECK ("clips"."blocked_reason" IS NOT NULL OR ("clips"."user_id" IS NOT NULL
    AND "clips"."gym_id" IS NOT NULL AND "clips"."sticker_code" IS NOT NULL AND "clips"."captured_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "clip_objects" ADD CONSTRAINT "clip_objects_clip_id_clips_id_fk" FOREIGN KEY ("clip_id") REFERENCES "public"."clips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clips" ADD CONSTRAINT "clips_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clips" ADD CONSTRAINT "clips_gym_id_gyms_id_fk" FOREIGN KEY ("gym_id") REFERENCES "public"."gyms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "clips_user_id_captured_at_index" ON "clips" USING btree ("user_id","captured_at");--> statement-breakpoint
-- Take the sticker_claims lock last: waiting for users or gyms should not queue registrations.
ALTER TABLE "sticker_claims" ADD COLUMN "owner_user_id" uuid;--> statement-breakpoint
ALTER TABLE "sticker_claims" ADD CONSTRAINT "sticker_claims_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
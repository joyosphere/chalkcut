SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "print_jobs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"issuance_id" uuid NOT NULL,
	CONSTRAINT "print_jobs_issuance_id_unique" UNIQUE("issuance_id"),
	CONSTRAINT "print_jobs_uuidv7_check" CHECK (uuid_extract_version("print_jobs"."id") IS NOT DISTINCT FROM 7)
);
--> statement-breakpoint
CREATE TABLE "sticker_issuances" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tap_grant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"gym_id" integer NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"issued_on" date GENERATED ALWAYS AS (("issued_at" AT TIME ZONE 'Asia/Seoul')::date) STORED NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "sticker_issuances_tap_grant_id_unique" UNIQUE("tap_grant_id"),
	CONSTRAINT "sticker_issuances_uuidv7_check" CHECK (uuid_extract_version("sticker_issuances"."id") IS NOT DISTINCT FROM 7),
	CONSTRAINT "sticker_issuances_time_check" CHECK (isfinite("sticker_issuances"."issued_at") AND ("sticker_issuances"."ended_at" IS NULL OR
    (isfinite("sticker_issuances"."ended_at") AND "sticker_issuances"."ended_at" >= "sticker_issuances"."issued_at")))
);
--> statement-breakpoint
ALTER TABLE "print_jobs" ADD CONSTRAINT "print_jobs_issuance_id_sticker_issuances_id_fk" FOREIGN KEY ("issuance_id") REFERENCES "public"."sticker_issuances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sticker_issuances" ADD CONSTRAINT "sticker_issuances_tap_grant_id_tap_grants_id_fk" FOREIGN KEY ("tap_grant_id") REFERENCES "public"."tap_grants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sticker_issuances" ADD CONSTRAINT "sticker_issuances_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sticker_issuances" ADD CONSTRAINT "sticker_issuances_gym_id_gyms_id_fk" FOREIGN KEY ("gym_id") REFERENCES "public"."gyms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sticker_issuances_current" ON "sticker_issuances" USING btree ("gym_id","issued_on","user_id") WHERE "sticker_issuances"."ended_at" IS NULL;

CREATE TABLE "gyms" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "gyms_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"slug" text NOT NULL,
	CONSTRAINT "gyms_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
INSERT INTO "gyms" ("slug") VALUES ('theclimb-seongsu');--> statement-breakpoint
ALTER TABLE "sticker_claims" RENAME COLUMN "local_day" TO "registered_on";--> statement-breakpoint
ALTER TABLE "sticker_claims" DROP CONSTRAINT "sticker_claims_gym_local_day_code_unique";--> statement-breakpoint
ALTER TABLE "sticker_claims" ADD COLUMN "gym_id" integer;--> statement-breakpoint
UPDATE "sticker_claims" AS c SET "gym_id" = g.id FROM "gyms" AS g WHERE c.gym = g.slug;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT FROM sticker_claims WHERE gym_id IS NULL) THEN
    RAISE EXCEPTION 'Unmapped gym in sticker_claims; reconcile gym slugs before migrating';
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "sticker_claims" ALTER COLUMN "gym_id" SET NOT NULL;--> statement-breakpoint
-- Set the default separately: the original rows have dates but no recorded times.
ALTER TABLE "sticker_claims" ADD COLUMN "registered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sticker_claims" ALTER COLUMN "registered_at" SET DEFAULT now();--> statement-breakpoint
ALTER TABLE "sticker_claims" ADD CONSTRAINT "sticker_claims_gym_id_gyms_id_fk" FOREIGN KEY ("gym_id") REFERENCES "public"."gyms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sticker_claims" DROP COLUMN "gym";--> statement-breakpoint
ALTER TABLE "sticker_claims" ADD CONSTRAINT "sticker_claims_gym_id_registered_on_code_unique" UNIQUE("gym_id","registered_on","code");

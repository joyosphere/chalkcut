SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "issued_sticker_labels" (
	"request_id" uuid PRIMARY KEY NOT NULL,
	"gym_id" integer NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"issued_on" date GENERATED ALWAYS AS (("issued_at" AT TIME ZONE 'Asia/Seoul')::date) STORED NOT NULL,
	"marker_id" integer NOT NULL,
	"qr_code" text NOT NULL,
	CONSTRAINT "issued_sticker_labels_qr_code_unique" UNIQUE("qr_code"),
	CONSTRAINT "issued_sticker_labels_gym_id_issued_on_marker_id_unique" UNIQUE("gym_id","issued_on","marker_id"),
	CONSTRAINT "issued_sticker_labels_time_check" CHECK (isfinite("issued_sticker_labels"."issued_at")),
	CONSTRAINT "issued_sticker_labels_marker_check" CHECK ("issued_sticker_labels"."marker_id" BETWEEN 0 AND 49),
	CONSTRAINT "issued_sticker_labels_qr_check" CHECK ("issued_sticker_labels"."qr_code" COLLATE "C" ~ '^[0-9a-f]{32}$')
);
--> statement-breakpoint
ALTER TABLE "issued_sticker_labels" ADD CONSTRAINT "issued_sticker_labels_gym_id_gyms_id_fk" FOREIGN KEY ("gym_id") REFERENCES "public"."gyms"("id") ON DELETE no action ON UPDATE no action;
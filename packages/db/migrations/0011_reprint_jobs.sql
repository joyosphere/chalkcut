SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "print_grant_uses" (
	"tap_grant_id" uuid PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE "print_jobs" DROP CONSTRAINT "print_jobs_issuance_id_unique";--> statement-breakpoint
ALTER TABLE "print_jobs" ADD COLUMN "reprint_grant_id" uuid;--> statement-breakpoint
ALTER TABLE "print_grant_uses" ADD CONSTRAINT "print_grant_uses_tap_grant_id_tap_grants_id_fk" FOREIGN KEY ("tap_grant_id") REFERENCES "public"."tap_grants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "print_jobs" ADD CONSTRAINT "print_jobs_reprint_grant_id_tap_grants_id_fk" FOREIGN KEY ("reprint_grant_id") REFERENCES "public"."tap_grants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "print_jobs_issuance_id_unique" ON "print_jobs" USING btree ("issuance_id") WHERE "print_jobs"."reprint_grant_id" IS NULL;--> statement-breakpoint

-- Reserve only for inserted rows, including issuances still waiting for their first job.
CREATE FUNCTION reserve_print_grant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'sticker_issuances' THEN
    INSERT INTO public.print_grant_uses (tap_grant_id) VALUES (NEW.tap_grant_id);
  ELSE
    INSERT INTO public.print_grant_uses (tap_grant_id) VALUES (NEW.reprint_grant_id);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER reserve_initial_grant AFTER INSERT ON sticker_issuances
FOR EACH ROW EXECUTE FUNCTION reserve_print_grant();
--> statement-breakpoint
CREATE TRIGGER reserve_reprint_grant AFTER INSERT ON print_jobs
FOR EACH ROW WHEN (NEW.reprint_grant_id IS NOT NULL) EXECUTE FUNCTION reserve_print_grant();
--> statement-breakpoint
-- Installing the issuance trigger first blocks concurrent writes during the backfill.
INSERT INTO print_grant_uses (tap_grant_id) SELECT tap_grant_id FROM sticker_issuances;
--> statement-breakpoint
CREATE FUNCTION preserve_print_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Print job identity and grant reservations are immutable' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER preserve_print_job BEFORE DELETE OR UPDATE OF id, issuance_id, reprint_grant_id ON print_jobs
FOR EACH ROW EXECUTE FUNCTION preserve_print_history();
--> statement-breakpoint
CREATE TRIGGER preserve_grant_use BEFORE DELETE OR UPDATE ON print_grant_uses
FOR EACH ROW EXECUTE FUNCTION preserve_print_history();

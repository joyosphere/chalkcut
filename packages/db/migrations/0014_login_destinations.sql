SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "login_attempts" DROP CONSTRAINT "login_attempts_destination_check";--> statement-breakpoint
ALTER TABLE "login_attempts" ADD CONSTRAINT "login_attempts_destination_check" CHECK ("login_attempts"."destination" COLLATE "C" IN ('checkin', 'clips', 'home', 'poster', 'onsite'));

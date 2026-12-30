CREATE TABLE "login_attempts" (
	"cookie_hash" text PRIMARY KEY NOT NULL,
	"state" text NOT NULL,
	"nonce" text NOT NULL,
	"verifier" text NOT NULL,
	"destination" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "login_attempts_cookie_hash_check" CHECK ("login_attempts"."cookie_hash" COLLATE "C" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "login_attempts_state_check" CHECK ("login_attempts"."state" ~ '\S'),
	CONSTRAINT "login_attempts_nonce_check" CHECK ("login_attempts"."nonce" ~ '\S'),
	CONSTRAINT "login_attempts_verifier_check" CHECK ("login_attempts"."verifier" ~ '\S'),
	CONSTRAINT "login_attempts_destination_check" CHECK ("login_attempts"."destination" COLLATE "C" IN ('checkin', 'clips')),
	CONSTRAINT "login_attempts_expiry_check" CHECK (isfinite("login_attempts"."expires_at"))
);

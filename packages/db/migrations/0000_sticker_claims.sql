CREATE TABLE "sticker_claims" (
	"gym" text NOT NULL,
	"local_day" date NOT NULL,
	"code" text NOT NULL,
	"owner" text NOT NULL,
	CONSTRAINT "sticker_claims_gym_local_day_code_unique" UNIQUE("gym","local_day","code")
);

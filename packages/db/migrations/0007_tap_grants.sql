CREATE TABLE "tap_grants" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"token_hash" text NOT NULL,
	CONSTRAINT "tap_grants_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "tap_grants_uuidv7_check" CHECK (uuid_extract_version("tap_grants"."id") IS NOT DISTINCT FROM 7),
	CONSTRAINT "tap_grants_digest_check" CHECK ("tap_grants"."token_hash" COLLATE "C" ~ '^[0-9a-f]{64}$')
);

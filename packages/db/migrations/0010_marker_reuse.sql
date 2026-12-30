SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "sticker_issuances" ADD COLUMN "dictionary_version" text NOT NULL;--> statement-breakpoint
ALTER TABLE "sticker_issuances" ADD COLUMN "marker_bits" text NOT NULL;--> statement-breakpoint
ALTER TABLE "sticker_issuances" ADD CONSTRAINT "sticker_issuances_dictionary_check" CHECK ("sticker_issuances"."dictionary_version" ~ '\S');--> statement-breakpoint
ALTER TABLE "sticker_issuances" ADD CONSTRAINT "sticker_issuances_grid_check" CHECK ("sticker_issuances"."marker_bits" COLLATE "C" ~ '^[01]+$' AND
    sqrt(length("sticker_issuances"."marker_bits")) = floor(sqrt(length("sticker_issuances"."marker_bits"))));--> statement-breakpoint

-- Singleton ranges give GiST exact equality without an extension.
CREATE TYPE marker_grid AS RANGE (subtype = text, collation = "C");
--> statement-breakpoint
CREATE FUNCTION marker_rotation_key(bits text) RETURNS marker_grid
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN (
  WITH grid AS (SELECT sqrt(length(bits))::integer AS n),
  rotated AS (
    -- Read the row-major grid clockwise. Reversing either string adds 180 degrees.
    SELECT string_agg(substr(bits, (n - 1 - i % n) * n + i / n + 1, 1), '' ORDER BY i) AS turn
    FROM grid, generate_series(0, length(bits) - 1) i
  ), canonical AS (
    SELECT least(bits COLLATE "C", turn, reverse(bits), reverse(turn)) AS key FROM rotated
  )
  SELECT marker_grid(key, key, '[]') FROM canonical
);
--> statement-breakpoint
-- Deployments always install P5. Only the fresh B3 test fixture overrides this constant.
CREATE FUNCTION marker_reuse_period() RETURNS interval LANGUAGE sql IMMUTABLE RETURN interval '1 year';
--> statement-breakpoint
ALTER TABLE sticker_issuances ADD CONSTRAINT sticker_issuances_marker_reuse
EXCLUDE USING gist (
  int8range(gym_id, gym_id, '[]') WITH =,
  marker_rotation_key(marker_bits) WITH =,
  tsrange(issued_at AT TIME ZONE 'Asia/Seoul',
          (issued_at AT TIME ZONE 'Asia/Seoul') + marker_reuse_period(), '[)') WITH &&
);
--> statement-breakpoint
CREATE FUNCTION preserve_marker_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Marker assignments are immutable' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER preserve_marker_assignment
BEFORE DELETE OR UPDATE OF id, tap_grant_id, user_id, gym_id, issued_at, marker_bits, dictionary_version
ON sticker_issuances
FOR EACH ROW EXECUTE FUNCTION preserve_marker_assignment();

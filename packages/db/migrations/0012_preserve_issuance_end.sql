SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE FUNCTION preserve_issuance_end() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Issuance end time is immutable' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER preserve_issuance_end BEFORE UPDATE OF ended_at ON sticker_issuances
FOR EACH ROW WHEN (OLD.ended_at IS NOT NULL AND NEW.ended_at IS DISTINCT FROM OLD.ended_at)
EXECUTE FUNCTION preserve_issuance_end();

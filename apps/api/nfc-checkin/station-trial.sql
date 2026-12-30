-- Provision once in the isolated trial database, never in product migrations.
CREATE SCHEMA station_trial;
CREATE DOMAIN station_trial.id AS uuid
  CHECK (uuid_extract_version(VALUE) IS NOT DISTINCT FROM 7);

CREATE TABLE station_trial.gyms (
  gym_id station_trial.id PRIMARY KEY,
  ledger_id integer NOT NULL UNIQUE
);
CREATE TABLE station_trial.printers (
  printer_id station_trial.id PRIMARY KEY,
  gym_id station_trial.id NOT NULL
);
CREATE TABLE station_trial.queue (
  job_id station_trial.id PRIMARY KEY,
  printer_id station_trial.id NOT NULL,
  position integer NOT NULL,
  UNIQUE (printer_id, position)
);

-- One durable row is both the consumed job and the unresolved printer hold.
CREATE TABLE station_trial.claims (
  job_id station_trial.id PRIMARY KEY,
  printer_id station_trial.id NOT NULL UNIQUE,
  station_id station_trial.id NOT NULL,
  gym_id station_trial.id NOT NULL,
  ledger_id integer NOT NULL
);

-- A receipt is not an outcome. The claim remains the printer hold.
CREATE TABLE station_trial.attempts (
  job_id station_trial.id PRIMARY KEY REFERENCES station_trial.claims (job_id)
);

CREATE TABLE ai_usage_daily (
  day date NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')::date,
  provider text NOT NULL,
  model text NOT NULL,
  operation text NOT NULL,
  calls bigint NOT NULL,
  errors bigint NOT NULL,
  input_tokens bigint NOT NULL,
  output_tokens bigint NOT NULL,
  missing bigint NOT NULL,
  PRIMARY KEY (day, provider, model, operation)
);

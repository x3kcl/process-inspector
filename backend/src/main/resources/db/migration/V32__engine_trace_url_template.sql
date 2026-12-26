-- P-73b (#976): a second link template per engine, for traces next to telemetry_url_template
-- (logs). Nullable without a default: no template, no link.
ALTER TABLE engine_registry ADD COLUMN trace_url_template text;

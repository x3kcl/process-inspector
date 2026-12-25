-- P-71a (#951): durable sent-markers for the incident webhook. One event per episode and
-- transition: the dispatcher sends the start event (OPEN or REGRESSED) while
-- webhook_start_sent_at is NULL and the RESOLVED event while the episode has ended and
-- webhook_end_sent_at is NULL, and stamps the marker only after the receiver answered 2xx.
-- A restart therefore neither re-sends nor loses an event.
--
-- Existing rows are back-filled so that turning the hook on does not replay history: every
-- start counts as sent, and every end that already happened counts as sent. A live episode
-- keeps a NULL end marker, so its later resolve is still announced. Nullable columns without a
-- default: the entity maps them as plain optional fields (ddl-auto=validate holds).
ALTER TABLE incident_episode
    ADD COLUMN webhook_start_sent_at timestamptz,
    ADD COLUMN webhook_end_sent_at timestamptz;

UPDATE incident_episode SET webhook_start_sent_at = now();
UPDATE incident_episode SET webhook_end_sent_at = now() WHERE ended_at IS NOT NULL;

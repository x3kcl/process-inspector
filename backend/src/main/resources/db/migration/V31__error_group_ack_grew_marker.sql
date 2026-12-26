-- P-71c (#977): durable sent-marker for the incident webhook's GREW event. One event per
-- acknowledgement: the dispatcher sends it while webhook_grew_sent_at is NULL and the class was
-- observed past the acknowledged count by the resurface threshold, and stamps every slice row of
-- the acknowledgement after the receiver answered 2xx. Re-acknowledging replaces the rows, so a
-- new acknowledgement starts unsent.
--
-- No back-fill: growth is current state, not history. An acknowledgement whose class is past its
-- count when the hook is first on is announced once, if the class was seen in the last 24 hours.
-- Nullable without a default: the entity maps it as a plain optional field (ddl-auto=validate).
ALTER TABLE error_group_ack
    ADD COLUMN webhook_grew_sent_at timestamptz;

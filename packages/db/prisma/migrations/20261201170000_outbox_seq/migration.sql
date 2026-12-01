-- Events written in one transaction share occurred_at (now() is fixed per transaction);
-- a sequence gives strict write order for delivery (e.g. approval level 1 decided before level 2 requested).
ALTER TABLE outbox_event ADD COLUMN seq BIGSERIAL NOT NULL;
CREATE INDEX "outbox_event_seq_idx" ON outbox_event (seq);
DROP INDEX IF EXISTS outbox_pending_idx;
CREATE INDEX outbox_pending_idx ON outbox_event (seq) WHERE dispatched_at IS NULL;

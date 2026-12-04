-- Apply to existing databases as well as new installations.
ALTER TABLE events ADD COLUMN IF NOT EXISTS client_request_id VARCHAR(64);
CREATE UNIQUE INDEX IF NOT EXISTS idx_events_client_request
    ON events (user_id, client_request_id);

CREATE TABLE IF NOT EXISTS devices (
 id TEXT PRIMARY KEY,
 display_name TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 last_seen TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS events (
 id BIGSERIAL PRIMARY KEY,
 device_id TEXT REFERENCES devices(id),
 event_type TEXT NOT NULL,
 detail JSONB NOT NULL DEFAULT '{}'::jsonb,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_events_created ON events(created_at);

-- Labora v0.5.4: requests are untrusted until teacher approval.
CREATE TABLE IF NOT EXISTS pairing_requests (
 id TEXT PRIMARY KEY,
 device_id TEXT NOT NULL,
 display_name TEXT NOT NULL,
 user_code TEXT NOT NULL,
 key_hash TEXT NOT NULL,
 machine_name TEXT,
 agent_version TEXT,
 ip TEXT,
 status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','completed','rejected','expired')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 expires_at TIMESTAMPTZ NOT NULL,
 resolved_at TIMESTAMPTZ,
 resolved_by TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_pairing_active_code ON pairing_requests(user_code) WHERE status IN ('pending','approved');
CREATE INDEX IF NOT EXISTS idx_pairing_requests_status_expiry ON pairing_requests(status,expires_at);
CREATE INDEX IF NOT EXISTS idx_pairing_requests_ip ON pairing_requests(ip,status);

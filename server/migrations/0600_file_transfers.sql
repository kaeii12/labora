-- Labora v0.6.0 — Dosya gönderme / toplama (idempotent: tekrar çalıştırılabilir, mevcut veriye dokunmaz)
-- Yalnızca meta veri; dosya içerikleri diskte tutulur, PostgreSQL'de DEĞİL.
BEGIN;

CREATE TABLE IF NOT EXISTS labora_migrations (
 name TEXT PRIMARY KEY,
 applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS file_transfers (
 id TEXT PRIMARY KEY,
 file_name TEXT NOT NULL,
 size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
 sha256 TEXT,
 declared_mime TEXT,
 status TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading','ready','cancelled','expired','failed')),
 error TEXT,
 created_by TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 uploaded_at TIMESTAMPTZ,
 expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_file_transfers_created ON file_transfers(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_file_transfers_status ON file_transfers(status, expires_at);

CREATE TABLE IF NOT EXISTS file_transfer_targets (
 transfer_id TEXT NOT NULL REFERENCES file_transfers(id) ON DELETE CASCADE,
 device_id TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','completed','failed','cancelled','offline')),
 received_bytes BIGINT NOT NULL DEFAULT 0,
 attempts INTEGER NOT NULL DEFAULT 0,
 error TEXT,
 saved_as TEXT,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 completed_at TIMESTAMPTZ,
 PRIMARY KEY (transfer_id, device_id)
);
CREATE INDEX IF NOT EXISTS idx_file_targets_device ON file_transfer_targets(device_id, status);

CREATE TABLE IF NOT EXISTS collection_sessions (
 id TEXT PRIMARY KEY,
 title TEXT NOT NULL,
 note TEXT,
 folder TEXT NOT NULL UNIQUE,
 max_bytes BIGINT NOT NULL,
 status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
 created_by TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 expires_at TIMESTAMPTZ NOT NULL,
 closed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_collection_sessions_created ON collection_sessions(created_at DESC);

CREATE TABLE IF NOT EXISTS collection_targets (
 session_id TEXT NOT NULL REFERENCES collection_sessions(id) ON DELETE CASCADE,
 device_id TEXT NOT NULL,
 PRIMARY KEY (session_id, device_id)
);

CREATE TABLE IF NOT EXISTS file_submissions (
 id TEXT PRIMARY KEY,
 session_id TEXT NOT NULL REFERENCES collection_sessions(id) ON DELETE CASCADE,
 device_id TEXT NOT NULL,
 original_name TEXT NOT NULL,
 stored_path TEXT NOT NULL,          -- ToplananDosyalar köküne göre göreli yol
 size_bytes BIGINT NOT NULL,
 sha256 TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_file_submissions_session ON file_submissions(session_id, device_id, created_at);

INSERT INTO labora_migrations(name) VALUES ('0600_file_transfers') ON CONFLICT (name) DO NOTHING;
COMMIT;

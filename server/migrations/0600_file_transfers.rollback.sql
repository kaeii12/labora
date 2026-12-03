-- Labora v0.6.0 geri alma: YALNIZCA v0.6.0 tablolarını siler. devices, events, agent_* tablolarına dokunmaz.
-- Dikkat: gönderim/toplama kayıtları silinir (diskteki toplanan dosyalar silinmez).
BEGIN;
DROP TABLE IF EXISTS file_submissions;
DROP TABLE IF EXISTS collection_targets;
DROP TABLE IF EXISTS collection_sessions;
DROP TABLE IF EXISTS file_transfer_targets;
DROP TABLE IF EXISTS file_transfers;
DELETE FROM labora_migrations WHERE name='0600_file_transfers';
COMMIT;

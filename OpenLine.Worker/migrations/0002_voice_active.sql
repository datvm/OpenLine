ALTER TABLE clients ADD COLUMN voice_active_at TEXT;

CREATE INDEX idx_clients_voice_active ON clients (voice_active_at);

-- Complete OpenLine schema for a new, empty D1 database.

CREATE TABLE users (
  email TEXT PRIMARY KEY,
  name TEXT,
  agent_prompt TEXT,
  notify_sms INTEGER NOT NULL DEFAULT 1,
  notify_calls INTEGER NOT NULL DEFAULT 1,
  do_not_ring INTEGER NOT NULL DEFAULT 0,
  ring_timeout_sec INTEGER NOT NULL DEFAULT 25,
  -- Household admin. The first signed-in user claims owner; owners manage the rest.
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
  created_at TEXT NOT NULL
);

CREATE INDEX idx_users_role ON users (role);

CREATE TABLE clients (
  id TEXT PRIMARY KEY,
  user_email TEXT NOT NULL,
  identity TEXT NOT NULL UNIQUE,
  label TEXT,
  push_endpoint TEXT,
  push_p256dh TEXT,
  push_auth TEXT,
  last_seen TEXT,
  revoked_at TEXT,
  voice_active_at TEXT,
  -- SignalWire Fabric subscriber address (canonical_uri) for this device.
  fabric_address TEXT
);

CREATE INDEX idx_clients_user_email ON clients (user_email);
CREATE INDEX idx_clients_revoked ON clients (revoked_at);
CREATE INDEX idx_clients_voice_active ON clients (voice_active_at);

CREATE TABLE app_tokens (
  id TEXT PRIMARY KEY,
  user_email TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX idx_app_tokens_user ON app_tokens (user_email);
CREATE INDEX idx_app_tokens_expires ON app_tokens (expires_at);

CREATE TABLE numbers (
  e164 TEXT PRIMARY KEY,
  label TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_numbers_default ON numbers (is_default);
CREATE UNIQUE INDEX numbers_one_default ON numbers (is_default) WHERE is_default = 1;

CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  peer_e164 TEXT NOT NULL UNIQUE,
  last_message_at TEXT,
  last_body TEXT,
  -- Household seen: one timestamp per conversation, shared by every member.
  last_read_at TEXT
);

CREATE INDEX idx_conversations_last ON conversations (last_message_at DESC);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  from_e164 TEXT NOT NULL,
  to_e164 TEXT NOT NULL,
  body TEXT,
  -- Opaque provider message SID (Twilio or SignalWire).
  twilio_sid TEXT,
  delivery_status TEXT NOT NULL DEFAULT 'received',
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT
);

CREATE INDEX idx_messages_conversation_created ON messages (conversation_id, created_at);
CREATE INDEX idx_messages_created ON messages (created_at);
CREATE INDEX idx_messages_updated ON messages (updated_at);
CREATE INDEX idx_messages_twilio_sid ON messages (twilio_sid);

CREATE TABLE calls (
  id TEXT PRIMARY KEY,
  -- Opaque provider CallSid (Twilio or SignalWire); see provider.
  twilio_call_sid TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL DEFAULT 'twilio',
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  from_e164 TEXT,
  to_e164 TEXT,
  status TEXT NOT NULL CHECK (
    status IN (
      'ringing',
      'in-progress',
      'completed',
      'canceled',
      'no-answer',
      'voicemail',
      'bot'
    )
  ),
  answered_by_email TEXT,
  answered_by_identity TEXT,
  started_at TEXT,
  ended_at TEXT,
  duration_sec INTEGER,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_calls_updated ON calls (updated_at DESC);

CREATE TABLE agent_turns (
  id TEXT PRIMARY KEY,
  call_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('caller', 'agent')),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_agent_turns_call_created ON agent_turns (call_id, created_at);

CREATE TABLE voicemails (
  id TEXT PRIMARY KEY,
  call_id TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  duration_sec INTEGER,
  listened_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT
);

CREATE INDEX idx_voicemails_created ON voicemails (created_at);
CREATE INDEX idx_voicemails_call ON voicemails (call_id);
CREATE INDEX idx_voicemails_updated ON voicemails (updated_at);
CREATE UNIQUE INDEX idx_voicemails_r2_key ON voicemails (r2_key);

-- Tombstones so other devices drop a voicemail after its D1 row and R2 object are gone.
CREATE TABLE voicemail_deletions (
  id TEXT PRIMARY KEY,
  deleted_at TEXT NOT NULL
);

CREATE INDEX idx_voicemail_deletions_at ON voicemail_deletions (deleted_at);

-- Household settings that any member may change (ring timeout, hold music).
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

INSERT INTO settings (key, value) VALUES
  ('ring_timeout_sec', '25'),
  ('hold_music_url', 'https://s3.amazonaws.com/com.twilio.sounds.music/BusyStrings.mp3');

-- Operator config edited by owners (carrier keys, VAPID, Gemini, provider, public origins).
-- Secret rows hold AES-GCM ciphertext under the OPERATOR_SECRET_KEY Worker secret, never plaintext.
-- A non-empty Worker env value with the same meaning overrides the row.
CREATE TABLE operator_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  is_secret INTEGER NOT NULL DEFAULT 0 CHECK (is_secret IN (0, 1)),
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

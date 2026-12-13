CREATE TABLE users (
  email TEXT PRIMARY KEY,
  name TEXT,
  agent_prompt TEXT,
  notify_sms INTEGER NOT NULL DEFAULT 1,
  notify_calls INTEGER NOT NULL DEFAULT 1,
  do_not_ring INTEGER NOT NULL DEFAULT 0,
  ring_timeout_sec INTEGER NOT NULL DEFAULT 25,
  created_at TEXT NOT NULL
);

CREATE TABLE clients (
  id TEXT PRIMARY KEY,
  user_email TEXT NOT NULL,
  identity TEXT NOT NULL UNIQUE,
  label TEXT,
  push_endpoint TEXT,
  push_p256dh TEXT,
  push_auth TEXT,
  last_seen TEXT,
  revoked_at TEXT
);

CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  peer_e164 TEXT NOT NULL UNIQUE,
  last_message_at TEXT,
  last_body TEXT
);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  from_e164 TEXT NOT NULL,
  to_e164 TEXT NOT NULL,
  body TEXT,
  twilio_sid TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE calls (
  id TEXT PRIMARY KEY,
  twilio_call_sid TEXT NOT NULL UNIQUE,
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
      'voicemail'
    )
  ),
  answered_by_email TEXT,
  answered_by_identity TEXT,
  started_at TEXT,
  ended_at TEXT,
  duration_sec INTEGER,
  updated_at TEXT NOT NULL
);

CREATE TABLE voicemails (
  id TEXT PRIMARY KEY,
  call_id TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  duration_sec INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

INSERT INTO settings (key, value) VALUES ('ring_timeout_sec', '25');

CREATE INDEX idx_clients_user_email ON clients (user_email);
CREATE INDEX idx_clients_revoked ON clients (revoked_at);
CREATE INDEX idx_messages_conversation_created ON messages (conversation_id, created_at);
CREATE INDEX idx_messages_created ON messages (created_at);
CREATE INDEX idx_calls_updated ON calls (updated_at DESC);
CREATE INDEX idx_voicemails_created ON voicemails (created_at);
CREATE INDEX idx_voicemails_call ON voicemails (call_id);
CREATE INDEX idx_conversations_last ON conversations (last_message_at DESC);

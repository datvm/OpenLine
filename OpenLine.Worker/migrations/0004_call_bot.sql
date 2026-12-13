-- SQLite cannot alter a CHECK. Rebuild calls so status may be 'bot'
-- (assistant on the parent Call via ConversationRelay).

CREATE TABLE calls_bot (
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

INSERT INTO calls_bot (
  id, twilio_call_sid, direction, from_e164, to_e164, status,
  answered_by_email, answered_by_identity, started_at, ended_at, duration_sec, updated_at
)
SELECT
  id, twilio_call_sid, direction, from_e164, to_e164, status,
  answered_by_email, answered_by_identity, started_at, ended_at, duration_sec, updated_at
FROM calls;

DROP TABLE calls;
ALTER TABLE calls_bot RENAME TO calls;

CREATE INDEX idx_calls_updated ON calls (updated_at DESC);

CREATE TABLE agent_turns (
  id TEXT PRIMARY KEY,
  call_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('caller', 'agent')),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_agent_turns_call_created ON agent_turns (call_id, created_at);

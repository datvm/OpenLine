-- Outbound SMS delivery (Twilio status callback) and household-seen unread.
ALTER TABLE messages ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'received';
ALTER TABLE messages ADD COLUMN error_code TEXT;
ALTER TABLE messages ADD COLUMN error_message TEXT;
ALTER TABLE messages ADD COLUMN updated_at TEXT;

UPDATE messages
SET delivery_status = 'sent'
WHERE direction = 'outbound';

UPDATE messages
SET updated_at = created_at
WHERE updated_at IS NULL;

-- Household seen: one timestamp per conversation, shared by every member.
-- Existing threads start read so history does not all appear unread.
ALTER TABLE conversations ADD COLUMN last_read_at TEXT;

UPDATE conversations
SET last_read_at = last_message_at
WHERE last_read_at IS NULL;

-- Listened flag. Existing recordings start listened; new ones stay NULL until played.
ALTER TABLE voicemails ADD COLUMN listened_at TEXT;
ALTER TABLE voicemails ADD COLUMN updated_at TEXT;

UPDATE voicemails
SET listened_at = created_at
WHERE listened_at IS NULL;

UPDATE voicemails
SET updated_at = created_at
WHERE updated_at IS NULL;

-- Tombstones so other devices drop a voicemail after its D1 row and R2 object are gone.
CREATE TABLE voicemail_deletions (
  id TEXT PRIMARY KEY,
  deleted_at TEXT NOT NULL
);

CREATE INDEX idx_messages_updated ON messages (updated_at);
CREATE INDEX idx_messages_twilio_sid ON messages (twilio_sid);

-- Retried recording callbacks could insert a second row for the same object.
DELETE FROM voicemails
WHERE rowid NOT IN (
  SELECT MIN(rowid) FROM voicemails GROUP BY r2_key
);

CREATE UNIQUE INDEX idx_voicemails_r2_key ON voicemails (r2_key);
CREATE INDEX idx_voicemails_updated ON voicemails (updated_at);
CREATE INDEX idx_voicemail_deletions_at ON voicemail_deletions (deleted_at);

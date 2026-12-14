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

CREATE INDEX idx_app_tokens_hash ON app_tokens (token_hash);
CREATE INDEX idx_app_tokens_user ON app_tokens (user_email);
CREATE INDEX idx_app_tokens_expires ON app_tokens (expires_at);

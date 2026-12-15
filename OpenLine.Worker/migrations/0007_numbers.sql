CREATE TABLE numbers (
  e164 TEXT PRIMARY KEY,
  label TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_numbers_default ON numbers (is_default);

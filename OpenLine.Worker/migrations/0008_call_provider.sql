ALTER TABLE calls ADD COLUMN provider TEXT NOT NULL DEFAULT 'twilio';

CREATE UNIQUE INDEX numbers_one_default ON numbers (is_default) WHERE is_default = 1;

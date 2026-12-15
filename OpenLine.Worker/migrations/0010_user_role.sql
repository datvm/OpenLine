ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member';

UPDATE users
SET role = 'owner'
WHERE email = (
  SELECT email FROM users ORDER BY created_at ASC, email ASC LIMIT 1
);

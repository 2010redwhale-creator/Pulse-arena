CREATE TABLE IF NOT EXISTS arena_admission_attempts (
  client TEXT PRIMARY KEY,
  window INTEGER NOT NULL,
  attempts INTEGER NOT NULL
);

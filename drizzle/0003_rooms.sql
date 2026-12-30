
CREATE TABLE IF NOT EXISTS arena_rooms (
  code TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  body TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS arena_rooms_updated_at ON arena_rooms(updated_at);

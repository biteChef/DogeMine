CREATE TABLE social_settings (
  revision INTEGER PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  discord TEXT NOT NULL,
  telegram TEXT NOT NULL,
  x TEXT NOT NULL,
  actor TEXT NOT NULL,
  changed INTEGER NOT NULL
);

-- Owner switch for demo deposit requests (1 = users can request deposits, 0 = paused).
ALTER TABLE mining_settings ADD COLUMN deposits_open INTEGER NOT NULL DEFAULT 1;

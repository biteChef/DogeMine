ALTER TABLE mining_settings ADD COLUMN issue_addresses INTEGER NOT NULL DEFAULT 1 CHECK(issue_addresses IN (0,1));
--> statement-breakpoint
ALTER TABLE mining_settings ADD COLUMN withdrawals_open INTEGER NOT NULL DEFAULT 1 CHECK(withdrawals_open IN (0,1));
--> statement-breakpoint
CREATE TABLE preview_addresses(owner TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, address TEXT UNIQUE NOT NULL);

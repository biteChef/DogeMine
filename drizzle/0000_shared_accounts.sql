CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL, created_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), expires_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE demo_ledger (account_id TEXT NOT NULL REFERENCES accounts(id), reference TEXT NOT NULL, amount_micro INTEGER NOT NULL, description TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (account_id,reference));

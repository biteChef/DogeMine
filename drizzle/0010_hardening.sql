CREATE TABLE error_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL CHECK(source IN ('server','browser','job')), route TEXT, message TEXT NOT NULL, detail TEXT, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, count INTEGER NOT NULL DEFAULT 1);
--> statement-breakpoint
CREATE INDEX error_log_recent ON error_log(last_at);
--> statement-breakpoint
CREATE INDEX error_log_dedupe ON error_log(source,route,message,last_at);
--> statement-breakpoint
CREATE TABLE account_deletions (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, at INTEGER NOT NULL, rows INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE backup_runs (seq INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL UNIQUE, key TEXT, rows INTEGER, bytes INTEGER, at INTEGER NOT NULL, ok INTEGER NOT NULL, detail TEXT);
--> statement-breakpoint
CREATE INDEX deposits_owner ON mining_deposits(owner,created);
--> statement-breakpoint
CREATE INDEX deposits_pending ON mining_deposits(confirmed,created);
--> statement-breakpoint
CREATE INDEX withdrawals_owner ON mining_withdrawals(owner,created);
--> statement-breakpoint
CREATE INDEX withdrawals_status ON mining_withdrawals(status,created);
--> statement-breakpoint
CREATE INDEX withdrawals_address ON mining_withdrawals(address);
--> statement-breakpoint
CREATE INDEX ledger_kind ON demo_ledger(description,created_at);
--> statement-breakpoint
CREATE INDEX tickets_status ON support_tickets(status,updated);
--> statement-breakpoint
CREATE INDEX accounts_created ON accounts(created_at);
--> statement-breakpoint
CREATE INDEX referrals_sponsor ON mining_referrals(sponsor);

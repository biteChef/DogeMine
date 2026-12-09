ALTER TABLE mining_settings ADD COLUMN auto_withdraw_limit INTEGER NOT NULL DEFAULT 0 CHECK(auto_withdraw_limit BETWEEN 0 AND 1000000000000);
--> statement-breakpoint
ALTER TABLE mining_settings ADD COLUMN payout_batch_size INTEGER NOT NULL DEFAULT 30 CHECK(payout_batch_size BETWEEN 1 AND 100);
--> statement-breakpoint
CREATE TABLE core_batches (
 id TEXT PRIMARY KEY, raw TEXT, txid TEXT UNIQUE, finished INTEGER NOT NULL DEFAULT 0 CHECK(finished IN (0,1)),
 CHECK((raw IS NULL)=(txid IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX core_active_batch ON core_batches(finished) WHERE finished=0;
--> statement-breakpoint
ALTER TABLE mining_withdrawals ADD COLUMN batch_id TEXT REFERENCES core_batches(id);
--> statement-breakpoint
ALTER TABLE mining_withdrawals ADD COLUMN chain_txid TEXT;
--> statement-breakpoint
DROP INDEX core_one_sending;
--> statement-breakpoint
CREATE INDEX withdrawal_queue ON mining_withdrawals(status,created,id);
--> statement-breakpoint
CREATE INDEX withdrawal_batch ON mining_withdrawals(batch_id);
--> statement-breakpoint
CREATE TRIGGER auto_approve_withdrawal AFTER INSERT ON mining_withdrawals
WHEN NEW.status='Pending' AND EXISTS(SELECT 1 FROM core_wallet)
 AND NEW.amount <= COALESCE((SELECT auto_withdraw_limit FROM mining_settings ORDER BY revision DESC LIMIT 1),0)
BEGIN
 UPDATE mining_withdrawals SET status='Approved',reviewer='automatic',reviewed=NEW.created WHERE id=NEW.id;
END;

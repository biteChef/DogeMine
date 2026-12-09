CREATE TABLE core_wallet (singleton INTEGER PRIMARY KEY CHECK(singleton=1), anchor TEXT UNIQUE NOT NULL);
--> statement-breakpoint
CREATE TABLE core_invoices (deposit TEXT PRIMARY KEY REFERENCES mining_deposits(id), address TEXT UNIQUE NOT NULL);
--> statement-breakpoint
CREATE TABLE core_payouts (withdrawal TEXT PRIMARY KEY REFERENCES mining_withdrawals(id), raw TEXT NOT NULL, txid TEXT UNIQUE NOT NULL);
--> statement-breakpoint
CREATE UNIQUE INDEX core_one_sending ON mining_withdrawals(status) WHERE status='Sending';
--> statement-breakpoint
DROP TRIGGER notify_withdrawal;
--> statement-breakpoint
CREATE TRIGGER notify_withdrawal AFTER UPDATE OF status ON mining_withdrawals WHEN OLD.status IN ('Sending','Pending') AND NEW.status IN ('Paid','Declined') BEGIN
 INSERT OR IGNORE INTO notifications(id,account,kind,title,body,link,created,read_at) VALUES('withdrawal:'||NEW.id,NEW.owner,'Withdrawal','Withdrawal '||lower(NEW.status),
  CASE WHEN NEW.status='Paid' THEN printf('%.6f DOGE paid · reference %s',NEW.amount/1e6,NEW.receipt) ELSE printf('%.6f DOGE returned to your balance.',NEW.amount/1e6) END,'#withdraw',NEW.reviewed,NULL);
END;

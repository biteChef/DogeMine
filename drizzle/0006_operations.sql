ALTER TABLE sessions ADD COLUMN created INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN seen INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN agent TEXT;
--> statement-breakpoint
CREATE INDEX sessions_account ON sessions(account_id,expires_at);
--> statement-breakpoint
ALTER TABLE mining_settings ADD COLUMN otp_hour INTEGER NOT NULL DEFAULT 5;
--> statement-breakpoint
ALTER TABLE mining_settings ADD COLUMN pending_deposits INTEGER NOT NULL DEFAULT 3;
--> statement-breakpoint
ALTER TABLE mining_settings ADD COLUMN min_withdraw INTEGER NOT NULL DEFAULT 100000;
--> statement-breakpoint
ALTER TABLE mining_settings ADD COLUMN daily_withdraw INTEGER NOT NULL DEFAULT 10000000000;
--> statement-breakpoint
ALTER TABLE mining_settings ADD COLUMN session_days INTEGER NOT NULL DEFAULT 30;
--> statement-breakpoint
CREATE TABLE auth_requests (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, email TEXT NOT NULL, ip TEXT, at INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX auth_requests_email ON auth_requests(email,kind,at);
--> statement-breakpoint
CREATE INDEX auth_requests_ip ON auth_requests(ip,kind,at);
--> statement-breakpoint
CREATE TABLE staff_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL UNIQUE, email TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('Support','Viewer','Removed')), actor TEXT NOT NULL REFERENCES accounts(id), at INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX staff_email ON staff_events(email,seq);
--> statement-breakpoint
CREATE TABLE account_status (seq INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL UNIQUE, account TEXT NOT NULL REFERENCES accounts(id),
 status TEXT NOT NULL CHECK(status IN ('Frozen','Active')), reason TEXT NOT NULL, actor TEXT NOT NULL REFERENCES accounts(id), at INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX account_status_account ON account_status(account,seq);
--> statement-breakpoint
CREATE TABLE account_notes (id TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id), body TEXT NOT NULL, author TEXT NOT NULL REFERENCES accounts(id), created INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX account_notes_account ON account_notes(account,created);
--> statement-breakpoint
CREATE TABLE job_runs (seq INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, started INTEGER NOT NULL, finished INTEGER, ok INTEGER, detail TEXT);
--> statement-breakpoint
CREATE TABLE backup_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL REFERENCES accounts(id), at INTEGER NOT NULL, rows INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE notifications (id TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id), kind TEXT NOT NULL, title TEXT NOT NULL,
 body TEXT NOT NULL, link TEXT NOT NULL, created INTEGER NOT NULL, read_at INTEGER);
--> statement-breakpoint
CREATE INDEX notifications_account ON notifications(account,created);
--> statement-breakpoint
CREATE TRIGGER notify_deposit AFTER UPDATE OF confirmed ON mining_deposits WHEN OLD.confirmed IS NULL AND NEW.confirmed IS NOT NULL BEGIN
 INSERT OR IGNORE INTO notifications VALUES('deposit:'||NEW.id,NEW.owner,'Deposit','Deposit confirmed',printf('%.6f DOGE confirmed. Your mining contract has started.',NEW.amount/1e6),'#mining',NEW.confirmed,NULL);
END;
--> statement-breakpoint
CREATE TRIGGER notify_withdrawal AFTER UPDATE OF status ON mining_withdrawals WHEN OLD.status='Pending' AND NEW.status<>'Pending' BEGIN
 INSERT OR IGNORE INTO notifications VALUES('withdrawal:'||NEW.id,NEW.owner,'Withdrawal','Withdrawal '||lower(NEW.status),
  CASE WHEN NEW.status='Paid' THEN printf('%.6f DOGE paid · reference %s',NEW.amount/1e6,NEW.receipt) ELSE printf('%.6f DOGE returned to your balance.',NEW.amount/1e6) END,'#withdraw',NEW.reviewed,NULL);
END;
--> statement-breakpoint
CREATE TRIGGER notify_contract AFTER INSERT ON contract_actions BEGIN
 INSERT OR IGNORE INTO notifications SELECT 'contract:'||NEW.seq,owner,'Contract',
  CASE NEW.action WHEN 'Pause' THEN 'Contract paused' WHEN 'Hold' THEN 'Contract on hold' WHEN 'Lock' THEN 'Contract locked' WHEN 'Release' THEN 'Contract resumed' ELSE 'Contract retired' END,
  printf('%g MH/s contract · %s',mh,NEW.reason),'#mining',NEW.at,NULL FROM mining_contracts WHERE deposit=NEW.contract;
END;
--> statement-breakpoint
CREATE TRIGGER notify_support AFTER INSERT ON support_messages WHEN NEW.staff=1 BEGIN
 INSERT OR IGNORE INTO notifications SELECT 'support:'||NEW.id,owner,'Support',CASE WHEN NEW.kind='Message' THEN 'Support replied' ELSE 'Ticket '||lower(NEW.body) END,
  subject,'#help/'||id,NEW.created,NULL FROM support_tickets WHERE id=NEW.ticket;
END;
--> statement-breakpoint
CREATE TRIGGER notify_commission AFTER INSERT ON demo_ledger WHEN NEW.description='Referral commission' BEGIN
 INSERT OR IGNORE INTO notifications VALUES('commission:'||NEW.reference,NEW.account_id,'Referral','Referral commission earned',printf('+%.6f DOGE from a referred purchase.',NEW.amount_micro/1e6),'#referral',NEW.created_at,NULL);
END;
--> statement-breakpoint
CREATE TRIGGER notify_adjustment AFTER INSERT ON ledger_adjustments BEGIN
 INSERT OR IGNORE INTO notifications VALUES('adjust:'||NEW.id,NEW.account,'Balance',CASE WHEN NEW.amount>0 THEN 'Balance credited' ELSE 'Balance adjusted' END,printf('%+.6f DOGE · %s',NEW.amount/1e6,NEW.reason),'#transactions',NEW.created,NULL);
END;
--> statement-breakpoint
CREATE TRIGGER notify_status AFTER INSERT ON account_status BEGIN
 INSERT OR IGNORE INTO notifications VALUES('status:'||NEW.seq,NEW.account,'Account',CASE NEW.status WHEN 'Frozen' THEN 'Account frozen' ELSE 'Account unfrozen' END,NEW.reason,'#overview',NEW.at,NULL);
END;

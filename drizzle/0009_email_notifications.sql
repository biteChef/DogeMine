ALTER TABLE notifications ADD COLUMN email_status TEXT;
--> statement-breakpoint
ALTER TABLE notifications ADD COLUMN email_attempts INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE notifications ADD COLUMN emailed_at INTEGER;
--> statement-breakpoint
-- Notifications created before email delivery existed are never emailed.
UPDATE notifications SET email_status='skipped';
--> statement-breakpoint
CREATE INDEX notifications_outbox ON notifications(created) WHERE email_status IS NULL;
--> statement-breakpoint
ALTER TABLE accounts ADD COLUMN email_notifications INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
CREATE TABLE email_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, recipient TEXT NOT NULL, subject TEXT NOT NULL, ok INTEGER NOT NULL, detail TEXT, at INTEGER NOT NULL);
--> statement-breakpoint
DROP TRIGGER notify_deposit;
--> statement-breakpoint
CREATE TRIGGER notify_deposit AFTER UPDATE OF confirmed ON mining_deposits WHEN OLD.confirmed IS NULL AND NEW.confirmed IS NOT NULL BEGIN
 INSERT OR IGNORE INTO notifications(id,account,kind,title,body,link,created,read_at) VALUES('deposit:'||NEW.id,NEW.owner,'Deposit','Deposit confirmed',printf('%.6f DOGE confirmed. Your mining contract has started.',NEW.amount/1e6),'#mining',NEW.confirmed,NULL);
END;
--> statement-breakpoint
DROP TRIGGER notify_withdrawal;
--> statement-breakpoint
CREATE TRIGGER notify_withdrawal AFTER UPDATE OF status ON mining_withdrawals WHEN OLD.status='Pending' AND NEW.status<>'Pending' BEGIN
 INSERT OR IGNORE INTO notifications(id,account,kind,title,body,link,created,read_at) VALUES('withdrawal:'||NEW.id,NEW.owner,'Withdrawal','Withdrawal '||lower(NEW.status),
  CASE WHEN NEW.status='Paid' THEN printf('%.6f DOGE paid · reference %s',NEW.amount/1e6,NEW.receipt) ELSE printf('%.6f DOGE returned to your balance.',NEW.amount/1e6) END,'#withdraw',NEW.reviewed,NULL);
END;
--> statement-breakpoint
DROP TRIGGER notify_contract;
--> statement-breakpoint
CREATE TRIGGER notify_contract AFTER INSERT ON contract_actions BEGIN
 INSERT OR IGNORE INTO notifications(id,account,kind,title,body,link,created,read_at) SELECT 'contract:'||NEW.seq,owner,'Contract',
  CASE NEW.action WHEN 'Pause' THEN 'Contract paused' WHEN 'Hold' THEN 'Contract on hold' WHEN 'Lock' THEN 'Contract locked' WHEN 'Release' THEN 'Contract resumed' ELSE 'Contract retired' END,
  printf('%g MH/s contract · %s',mh,NEW.reason),'#mining',NEW.at,NULL FROM mining_contracts WHERE deposit=NEW.contract;
END;
--> statement-breakpoint
DROP TRIGGER notify_support;
--> statement-breakpoint
CREATE TRIGGER notify_support AFTER INSERT ON support_messages WHEN NEW.staff=1 BEGIN
 INSERT OR IGNORE INTO notifications(id,account,kind,title,body,link,created,read_at) SELECT 'support:'||NEW.id,owner,'Support',CASE WHEN NEW.kind='Message' THEN 'Support replied' ELSE 'Ticket '||lower(NEW.body) END,
  subject,'#help/'||id,NEW.created,NULL FROM support_tickets WHERE id=NEW.ticket;
END;
--> statement-breakpoint
DROP TRIGGER notify_commission;
--> statement-breakpoint
CREATE TRIGGER notify_commission AFTER INSERT ON demo_ledger WHEN NEW.description='Referral commission' BEGIN
 INSERT OR IGNORE INTO notifications(id,account,kind,title,body,link,created,read_at) VALUES('commission:'||NEW.reference,NEW.account_id,'Referral','Referral commission earned',printf('+%.6f DOGE from a referred purchase.',NEW.amount_micro/1e6),'#referral',NEW.created_at,NULL);
END;
--> statement-breakpoint
DROP TRIGGER notify_adjustment;
--> statement-breakpoint
CREATE TRIGGER notify_adjustment AFTER INSERT ON ledger_adjustments BEGIN
 INSERT OR IGNORE INTO notifications(id,account,kind,title,body,link,created,read_at) VALUES('adjust:'||NEW.id,NEW.account,'Balance',CASE WHEN NEW.amount>0 THEN 'Balance credited' ELSE 'Balance adjusted' END,printf('%+.6f DOGE · %s',NEW.amount/1e6,NEW.reason),'#transactions',NEW.created,NULL);
END;
--> statement-breakpoint
DROP TRIGGER notify_status;
--> statement-breakpoint
CREATE TRIGGER notify_status AFTER INSERT ON account_status BEGIN
 INSERT OR IGNORE INTO notifications(id,account,kind,title,body,link,created,read_at) VALUES('status:'||NEW.seq,NEW.account,'Account',CASE NEW.status WHEN 'Frozen' THEN 'Account frozen' ELSE 'Account unfrozen' END,NEW.reason,'#overview',NEW.at,NULL);
END;

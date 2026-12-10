-- Each mining contract references its original order. Historical orders were funded by deposits.
ALTER TABLE mining_deposits ADD COLUMN funding TEXT NOT NULL DEFAULT 'deposit' CHECK(funding IN ('deposit','balance'));
--> statement-breakpoint
CREATE VIEW external_deposits AS SELECT * FROM mining_deposits WHERE funding='deposit';
--> statement-breakpoint
DROP TRIGGER confirm_mining;
--> statement-breakpoint
CREATE TRIGGER confirm_mining AFTER UPDATE OF confirmed ON mining_deposits
WHEN OLD.confirmed IS NULL AND NEW.confirmed IS NOT NULL BEGIN
 INSERT INTO mining_contracts(deposit,owner,mh,daily,start,end)
 VALUES(NEW.id,NEW.owner,1.0*NEW.amount/NEW.price,NEW.daily,NEW.confirmed,NEW.confirmed+NEW.days*86400000);
 INSERT INTO demo_ledger SELECT NEW.owner,'deposit:'||NEW.id,NEW.amount,'Confirmed demo deposit',NEW.confirmed WHERE NEW.funding='deposit';
 INSERT INTO demo_ledger VALUES(NEW.owner,'purchase:'||NEW.id,-NEW.amount,'Hashpower purchase',NEW.confirmed);
 INSERT INTO demo_ledger SELECT NEW.sponsor,'referral:'||NEW.id,NEW.amount*NEW.commission/10000,'Referral commission',NEW.confirmed
 WHERE NEW.sponsor IS NOT NULL AND NEW.amount*NEW.commission/10000>0;
END;
--> statement-breakpoint
CREATE TRIGGER start_balance_purchase AFTER INSERT ON mining_deposits WHEN NEW.funding='balance' BEGIN
 UPDATE mining_deposits SET confirmed=NEW.created WHERE id=NEW.id;
END;
--> statement-breakpoint
DROP TRIGGER notify_deposit;
--> statement-breakpoint
CREATE TRIGGER notify_deposit AFTER UPDATE OF confirmed ON mining_deposits WHEN OLD.confirmed IS NULL AND NEW.confirmed IS NOT NULL BEGIN
 INSERT OR IGNORE INTO notifications(id,account,kind,title,body,link,created,read_at)
 VALUES(NEW.funding||':'||NEW.id,NEW.owner,CASE NEW.funding WHEN 'deposit' THEN 'Deposit' ELSE 'Mining' END,
 CASE NEW.funding WHEN 'deposit' THEN 'Deposit confirmed' ELSE 'Hashrate purchased' END,
 CASE NEW.funding WHEN 'deposit' THEN printf('%.6f DOGE confirmed. Your mining contract has started.',NEW.amount/1e6)
 ELSE printf('You spent %.6f DOGE from your balance. Your mining contract has started.',NEW.amount/1e6) END,'#mining',NEW.confirmed,NULL);
END;

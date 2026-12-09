CREATE TABLE mining_deposits (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(id), amount INTEGER NOT NULL CHECK(amount BETWEEN 1 AND 1000000000000),
 created INTEGER NOT NULL, confirmed INTEGER, reviewer TEXT, sponsor TEXT REFERENCES accounts(id),
 price INTEGER NOT NULL, days INTEGER NOT NULL, daily INTEGER NOT NULL, commission INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE mining_contracts (
 deposit TEXT PRIMARY KEY REFERENCES mining_deposits(id), owner TEXT NOT NULL REFERENCES accounts(id),
 mh REAL NOT NULL, daily INTEGER NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, credited INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX contract_owner ON mining_contracts(owner);
--> statement-breakpoint
CREATE TABLE mining_withdrawals (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(id), amount INTEGER NOT NULL CHECK(amount>0), address TEXT NOT NULL,
 created INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'Pending', reviewer TEXT, reviewed INTEGER, receipt TEXT UNIQUE
);
--> statement-breakpoint
CREATE TABLE mining_referrals(owner TEXT PRIMARY KEY REFERENCES accounts(id), sponsor TEXT REFERENCES accounts(id), CHECK(owner<>sponsor));
--> statement-breakpoint
CREATE TRIGGER confirm_mining AFTER UPDATE OF confirmed ON mining_deposits WHEN OLD.confirmed IS NULL AND NEW.confirmed IS NOT NULL BEGIN
 INSERT INTO mining_contracts(deposit,owner,mh,daily,start,end) VALUES(NEW.id,NEW.owner,1.0*NEW.amount/NEW.price,NEW.daily,NEW.confirmed,NEW.confirmed+NEW.days*86400000);
 INSERT INTO demo_ledger VALUES(NEW.owner,'deposit:'||NEW.id,NEW.amount,'Confirmed demo deposit',NEW.confirmed);
 INSERT INTO demo_ledger VALUES(NEW.owner,'purchase:'||NEW.id,-NEW.amount,'Hashpower purchase',NEW.confirmed);
 INSERT INTO demo_ledger SELECT NEW.sponsor,'referral:'||NEW.id,NEW.amount*NEW.commission/10000,'Referral commission',NEW.confirmed WHERE NEW.sponsor IS NOT NULL AND NEW.amount*NEW.commission/10000>0;
END;
--> statement-breakpoint
CREATE TRIGGER mining_credit AFTER UPDATE OF credited ON mining_contracts WHEN NEW.credited>OLD.credited BEGIN
 INSERT INTO demo_ledger VALUES(NEW.owner,'reward:'||NEW.deposit||':'||NEW.credited,NEW.credited-OLD.credited,'Mining reward',unixepoch()*1000);
END;
--> statement-breakpoint
CREATE TRIGGER reserve_withdrawal AFTER INSERT ON mining_withdrawals BEGIN
 INSERT INTO demo_ledger VALUES(NEW.owner,'withdrawal:'||NEW.id,-NEW.amount,'Withdrawal reserved',NEW.created);
END;
--> statement-breakpoint
CREATE TRIGGER refund_withdrawal AFTER UPDATE OF status ON mining_withdrawals WHEN OLD.status='Pending' AND NEW.status='Declined' BEGIN
 INSERT INTO demo_ledger VALUES(NEW.owner,'refund:'||NEW.id,NEW.amount,'Withdrawal declined · refund',NEW.reviewed);
END;

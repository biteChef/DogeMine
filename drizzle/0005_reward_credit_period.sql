ALTER TABLE mining_settings ADD COLUMN credit INTEGER NOT NULL DEFAULT 60;
--> statement-breakpoint
ALTER TABLE mining_contracts ADD COLUMN settled INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
DROP TRIGGER mining_credit;
--> statement-breakpoint
CREATE TRIGGER mining_credit AFTER UPDATE OF credited ON mining_contracts WHEN NEW.credited>OLD.credited BEGIN
 INSERT INTO demo_ledger VALUES(NEW.owner,'reward:'||NEW.deposit||':'||NEW.credited,NEW.credited-OLD.credited,'Mining reward',CASE WHEN NEW.settled>0 THEN NEW.settled ELSE unixepoch()*1000 END);
END;

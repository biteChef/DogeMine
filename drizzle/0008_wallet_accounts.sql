ALTER TABLE accounts ADD COLUMN wallet TEXT;
--> statement-breakpoint
ALTER TABLE mining_settings ADD COLUMN wallet_verify INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE UNIQUE INDEX accounts_wallet ON accounts(wallet) WHERE wallet IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER wallet_address_permanent BEFORE UPDATE OF wallet ON accounts WHEN OLD.wallet IS NOT NULL AND NEW.wallet IS NOT OLD.wallet BEGIN
 SELECT RAISE(ABORT,'A wallet account''s address is permanent');
END;
--> statement-breakpoint
CREATE TRIGGER wallet_withdrawal_address BEFORE INSERT ON mining_withdrawals
 WHEN (SELECT wallet FROM accounts WHERE id=NEW.owner) IS NOT NULL AND NEW.address<>(SELECT wallet FROM accounts WHERE id=NEW.owner) BEGIN
 SELECT RAISE(ABORT,'Wallet accounts withdraw only to their sign-in address');
END;
--> statement-breakpoint
CREATE TABLE wallet_challenges (id TEXT PRIMARY KEY, address TEXT NOT NULL, message TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, used INTEGER);
--> statement-breakpoint
CREATE INDEX wallet_challenges_address ON wallet_challenges(address,created);

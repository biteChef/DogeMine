CREATE TABLE support_tickets (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(id), subject TEXT NOT NULL, category TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'Open' CHECK(status IN ('Open','Answered','Closed')), created INTEGER NOT NULL, updated INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX support_owner ON support_tickets(owner,updated);
--> statement-breakpoint
CREATE TABLE support_messages (
 id TEXT PRIMARY KEY, ticket TEXT NOT NULL REFERENCES support_tickets(id), author TEXT NOT NULL REFERENCES accounts(id),
 staff INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL DEFAULT 'Message' CHECK(kind IN ('Message','Status')), body TEXT NOT NULL, created INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX support_thread ON support_messages(ticket,created);
--> statement-breakpoint
CREATE TABLE ledger_adjustments (
 id TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id), amount INTEGER NOT NULL CHECK(amount<>0),
 reason TEXT NOT NULL, actor TEXT NOT NULL REFERENCES accounts(id), created INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TRIGGER apply_adjustment AFTER INSERT ON ledger_adjustments BEGIN
 INSERT INTO demo_ledger VALUES(NEW.account,'adjust:'||NEW.id,NEW.amount,'Owner adjustment',NEW.created);
END;

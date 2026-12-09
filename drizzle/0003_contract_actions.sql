CREATE TABLE contract_actions(
 seq INTEGER PRIMARY KEY AUTOINCREMENT, request TEXT UNIQUE NOT NULL, contract TEXT NOT NULL REFERENCES mining_contracts(deposit),
 action TEXT NOT NULL CHECK(action IN ('Pause','Hold','Lock','Release','Delete')), at INTEGER NOT NULL,
 until_at INTEGER, actor TEXT NOT NULL, reason TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX contract_actions_history ON contract_actions(contract,seq);
--> statement-breakpoint
CREATE TRIGGER release_held_term AFTER INSERT ON contract_actions WHEN NEW.action='Release' BEGIN
 UPDATE mining_contracts SET end=end+COALESCE((SELECT CASE WHEN action='Hold' THEN MAX(0,NEW.at-at) ELSE 0 END FROM contract_actions WHERE contract=NEW.contract AND seq<NEW.seq ORDER BY seq DESC LIMIT 1),0) WHERE deposit=NEW.contract;
END;

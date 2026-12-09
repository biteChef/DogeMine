CREATE TABLE mining_settings (
 revision INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL UNIQUE, actor TEXT NOT NULL,
 changed INTEGER NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('fixed','network')), minutes INTEGER NOT NULL,
 price INTEGER NOT NULL, days INTEGER NOT NULL, daily INTEGER NOT NULL, commission INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE mining_rates (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, effective INTEGER NOT NULL, mode TEXT NOT NULL, rate REAL,
 expires INTEGER, height INTEGER, hash TEXT, difficulty REAL, sources TEXT, revision INTEGER NOT NULL REFERENCES mining_settings(revision)
);
--> statement-breakpoint
CREATE INDEX rates_time ON mining_rates(effective);
--> statement-breakpoint
CREATE TABLE mining_poll (singleton INTEGER PRIMARY KEY CHECK(singleton=1), next_check INTEGER NOT NULL, claim TEXT, issue TEXT);
--> statement-breakpoint
CREATE TRIGGER mining_mode_changed AFTER INSERT ON mining_settings BEGIN
 INSERT INTO mining_rates(effective,mode,revision) SELECT NEW.changed,NEW.mode,NEW.revision WHERE NEW.mode<>COALESCE((SELECT mode FROM mining_settings WHERE revision<NEW.revision ORDER BY revision DESC LIMIT 1),'fixed');
 INSERT INTO mining_poll VALUES(1,0,NULL,NULL) ON CONFLICT(singleton) DO UPDATE SET next_check=0,claim=NULL,issue=NULL;
END;

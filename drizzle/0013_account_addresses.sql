CREATE TABLE core_addresses (
 owner TEXT PRIMARY KEY REFERENCES accounts(id),
 address TEXT UNIQUE NOT NULL,
 remainder INTEGER NOT NULL DEFAULT 0 CHECK(remainder BETWEEN 0 AND 99)
);
--> statement-breakpoint
CREATE TABLE core_receipts (
 txid TEXT NOT NULL, vout INTEGER NOT NULL, owner TEXT NOT NULL REFERENCES core_addresses(owner),
 atoms INTEGER NOT NULL CHECK(atoms>0), PRIMARY KEY(txid,vout)
);
--> statement-breakpoint
CREATE TABLE core_scan (singleton INTEGER PRIMARY KEY CHECK(singleton=1), block TEXT NOT NULL);

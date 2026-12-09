# Dogecoin Core payments

The Node production server supports Dogecoin Core 1.14.9 with its wallet enabled. Set up a dedicated mainnet wallet and a fresh app DATA_DIR for the live ledger. Existing demo accounts, balances and contracts stay in the demo database. This integration moves DOGE and uses DogeMine’s existing contract accounting. It does not operate mining hardware.

## Node and app

Start dogecoind with a persistent data directory. For the app and daemon running directly on the same host, dogecoin.conf can contain:

```ini
server=1
prune=2200
txindex=0
rpcbind=127.0.0.1
rpcallowip=127.0.0.1
rpcuser=dogemine
rpcpassword=REPLACE_WITH_A_LONG_RANDOM_SECRET
```

Pruning limits local block storage after validation. Allow initial sync to finish. Keep the wallet loaded from first use. Back up the wallet with Core’s backupwallet command and keep the app database backed up separately. Secure the wallet and fund it with spendable DOGE for withdrawals and network fees. Signing requires an unlocked wallet.

Set DOGE_PAYMENT_MODE=core, DOGE_RPC_URL=http://127.0.0.1:22555, DOGE_RPC_USER and DOGE_RPC_PASSWORD on the app. DOGE_CONFIRMATIONS defaults to 6. Set the existing site and authentication settings, export the variables and run npm start. Docker Compose loads them from .env. For containers use the node's private service address, bind RPC only on the private network and allow only the app's address. Never publish RPC to the internet. Use a protected encrypted connection between hosts.

## Payment lifecycle

1. The Deposit tab shows a permanent address and locally generated QR code for the signed-in account. Scan or copy it and send any amount. The QR contains a dogecoin: URI without a preset amount.
2. The app checks wallet history at the configured depth every JOB_MINUTES (default 5). Each confirmed output is recorded once by transaction ID and output index. Its value purchases hashpower at the terms in force when processed. Fractions below the ledger’s six decimals carry forward on that account. Large deposits split across contracts at the existing per-contract limit. Pending invoices from earlier versions still settle under their original terms. In Admin → Settings, turn off **Issue new deposit addresses** to pause first-time issuance. Existing address holders can keep viewing their QR and receiving deposits. **Accept new withdrawal requests** is separate. Turning it off leaves pending reviews and previously approved payouts in progress. Deep reorganizations after credit require reconciliation.
3. A withdrawal reserves available earnings. The owner approves or declines it. One approved payout is processed at a time. A signed transaction is stored before broadcast. Retries use the same transaction. Paid means broadcast, and the receipt is its transaction ID. The wallet pays the miner fee.
4. A payout stuck in Sending retains its reservation. Check node sync, balance, signing availability and the stored transaction ID. Do not manually send a replacement or edit the reservation while its outcome is uncertain. Never spend from this wallet using another service.

After restoring a backup, reconcile every payment since the snapshot against Core wallet history before reopening the app. JSON restore places a hold on processing. With the app stopped, remove the core_restore_hold table only after updating the restored database with any missing invoices, reservations, signed transactions and receipts. Apply the same reconciliation to filesystem restores. Wallet recovery on a pruned node may require downloading historical blocks again.

## Regression test

Point DOGE_REGTEST_URL, DOGE_RPC_USER and DOGE_RPC_PASSWORD at a disposable pruned regtest node and run npm test. The integration test generates blocks, completes a deposit and verifies withdrawal recovery after a lost broadcast reply.

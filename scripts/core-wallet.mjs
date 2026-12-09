import {initialTerms} from '../worker/rates.mjs';
// Self-hosted Node runtime. Wallet RPC is never exposed through an HTTP route.
export function coreRpc(settings) {
  const url = new URL(settings.DOGE_RPC_URL);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      !settings.DOGE_RPC_USER || !settings.DOGE_RPC_PASSWORD) throw Error('Invalid Dogecoin RPC configuration');
  const auth = Buffer.from(settings.DOGE_RPC_USER + ':' + settings.DOGE_RPC_PASSWORD).toString('base64');
  return async (method, params = []) => {
    const response = await fetch(url, {method:'POST', redirect:'error', signal:AbortSignal.timeout(15000),
      headers:{Authorization:'Basic '+auth,'Content-Type':'application/json'},
      body:JSON.stringify({jsonrpc:'1.0',id:'dogemine',method,params})});
    const body = await response.json();
    if (!response.ok || body.error || body.id !== 'dogemine') throw Error('Dogecoin Core '+method+' failed');
    return body.result;
  };
}

export async function openCoreWallet(sql, rpc, confirmations = 6, chain = 'main') {
  if (!Number.isSafeInteger(confirmations) || confirmations < 1) throw Error('Invalid confirmation threshold');
  if(sql.prepare("SELECT 1 FROM sqlite_master WHERE name='core_restore_hold'").get())
    throw Error('Reconcile restored payments with the wallet before resuming. See docs/dogecoin-core.md');
  let anchor = sql.prepare('SELECT anchor FROM core_wallet').get()?.anchor;
  async function ready() {
    const info = await rpc('getblockchaininfo');
    if (info.chain !== chain || !info.pruned || !info.blocks || info.blocks !== info.headers ||
        info.initialblockdownload || !(info.mediantime > Date.now()/1000-3600))
      throw Error('Dogecoin mainnet node must be pruned and synchronized');
    if (anchor && !(await rpc('validateaddress',[anchor])).ismine) throw Error('Incorrect Dogecoin wallet');
  }
  await ready();
  if (!anchor) {
    if (sql.prepare('SELECT 1 FROM accounts LIMIT 1').get()) throw Error('Start live payments with a fresh DATA_DIR');
    anchor = await rpc('getnewaddress');
    sql.prepare('INSERT INTO core_wallet VALUES(1,?)').run(anchor);
  }
  async function invoice(id) {
    if (sql.prepare('SELECT 1 FROM core_invoices WHERE deposit=?').get(id)) return;
    await ready();
    const address = await rpc('getnewaddress');
    sql.prepare('INSERT INTO core_invoices VALUES(?,?) ON CONFLICT(deposit) DO NOTHING').run(id,address);
  }
  async function accountAddress(owner, sponsor) {
    const lookup=sql.prepare('SELECT address FROM core_addresses WHERE owner=?');
    const existing=lookup.get(owner);
    if(existing)return existing.address;
    const issuanceEnabled=()=>sql.prepare('SELECT issue_addresses FROM mining_settings ORDER BY revision DESC LIMIT 1').get()?.issue_addresses!==0;
    if(!issuanceEnabled())return null;
    await ready();
    const address=await rpc('getnewaddress');
    sql.exec('BEGIN IMMEDIATE');
    try {
      if(!issuanceEnabled()){
        sql.exec('COMMIT');
        return lookup.get(owner)?.address??null;
      }
      const referral=sponsor && sponsor!==owner && sql.prepare('SELECT 1 FROM accounts WHERE id=?').get(sponsor);
      sql.prepare('INSERT OR IGNORE INTO mining_referrals VALUES(?,?)').run(owner,referral?sponsor:null);
      sql.prepare('INSERT INTO core_addresses(owner,address) VALUES(?,?) ON CONFLICT(owner) DO NOTHING').run(owner,address);
      sql.exec('COMMIT');
    } catch(error){sql.exec('ROLLBACK');throw error}
    return lookup.get(owner).address;
  }

  async function scanDeposits() {
    const cursor=sql.prepare('SELECT block FROM core_scan').get()?.block;
    const batch=await rpc('listsinceblock',[cursor||'',confirmations]);
    if(!Array.isArray(batch.transactions)||!batch.lastblock)throw Error('Invalid wallet history');
    const terms=sql.prepare('SELECT price,days,daily,commission FROM mining_settings ORDER BY revision DESC LIMIT 1').get() || initialTerms;
    const lookup=sql.prepare('SELECT owner,remainder FROM core_addresses WHERE address=?');
    sql.exec('BEGIN IMMEDIATE');
    try {
      for(const tx of batch.transactions){
        if(tx.category!=='receive'||tx.confirmations<confirmations)continue;
        const account=lookup.get(tx.address);
        if(!account)continue;
        const atoms=Math.round(tx.amount*1e8);
        if(!Number.isSafeInteger(atoms)||atoms<=0||!Number.isInteger(tx.vout))throw Error('Invalid wallet output');
        const inserted=sql.prepare('INSERT OR IGNORE INTO core_receipts VALUES(?,?,?,?)').run(tx.txid,tx.vout,account.owner,atoms);
        if(!inserted.changes)continue;
        const total=atoms+account.remainder;
        sql.prepare('UPDATE core_addresses SET remainder=? WHERE owner=?').run(total%100,account.owner);
        const sponsor=sql.prepare('SELECT sponsor FROM mining_referrals WHERE owner=?').get(account.owner)?.sponsor;
        // The existing ledger uses millionths of DOGE and caps each contract at 1M DOGE.
        let remaining=Math.floor(total/100);
        while(remaining>0){
          const amount=Math.min(remaining,1e12), id=crypto.randomUUID(), now=Date.now();
          sql.prepare('INSERT INTO mining_deposits VALUES(?,?,?,?,NULL,NULL,?,?,?,?,?)')
            .run(id,account.owner,amount,now,sponsor??null,terms.price,terms.days,terms.daily,terms.commission);
          sql.prepare("UPDATE mining_deposits SET confirmed=?,reviewer='dogecoin-core' WHERE id=?").run(now,id);
          remaining-=amount;
        }
      }
      sql.prepare('INSERT OR REPLACE INTO core_scan VALUES(1,?)').run(batch.lastblock);
      sql.exec('COMMIT');
    } catch(error){sql.exec('ROLLBACK');throw error}
  }
  async function approve(id, reviewer, now) {
    await ready();
    sql.prepare(`UPDATE mining_withdrawals SET status='Sending',reviewer=?,reviewed=?
      WHERE id=? AND status='Pending' AND NOT EXISTS(SELECT 1 FROM mining_withdrawals WHERE status='Sending')`).run(reviewer,now,id);
    return ['Sending','Paid'].includes(sql.prepare('SELECT status FROM mining_withdrawals WHERE id=?').get(id)?.status);
  }
  async function broadcast() {
    const row = sql.prepare("SELECT * FROM mining_withdrawals WHERE status='Sending'").get();
    if (!row) return;
    let payout = sql.prepare('SELECT * FROM core_payouts WHERE withdrawal=?').get(row.id);
    if (!payout) {
      const unsigned = await rpc('createrawtransaction',[[],{[row.address]:row.amount/1e6}]);
      const funded = await rpc('fundrawtransaction',[unsigned]);
      const signed = await rpc('signrawtransaction',[funded.hex]);
      if (!signed.complete) throw Error('Payout requires an unlocked signing wallet');
      const {txid} = await rpc('decoderawtransaction',[signed.hex]);
      if (!/^[a-f0-9]{64}$/.test(txid)) throw Error('Invalid signed transaction');
      sql.prepare('INSERT INTO core_payouts VALUES(?,?,?) ON CONFLICT(withdrawal) DO NOTHING').run(row.id,signed.hex,txid);
      payout = sql.prepare('SELECT * FROM core_payouts WHERE withdrawal=?').get(row.id);
    }
    // A restart or a lost RPC reply can only rebroadcast the same transaction.
    try {
      if (await rpc('sendrawtransaction',[payout.raw]) !== payout.txid) throw Error('Unexpected txid');
    } catch (error) {
      const existing = await rpc('gettransaction',[payout.txid]);
      if (existing.txid !== payout.txid || !(existing.confirmations >= 1)) throw error;
    }
    sql.prepare("UPDATE mining_withdrawals SET status='Paid',receipt=? WHERE id=? AND status='Sending'").run(payout.txid,row.id);
  }
  async function poll() {
    await ready();
    for (const row of sql.prepare('SELECT id FROM mining_deposits WHERE confirmed IS NULL AND id NOT IN (SELECT deposit FROM core_invoices)').all()) await invoice(row.id);
    const pending = sql.prepare('SELECT d.id,d.amount,i.address FROM mining_deposits d JOIN core_invoices i ON i.deposit=d.id WHERE d.confirmed IS NULL').all();
    for (const d of pending) {
      const received = await rpc('getreceivedbyaddress',[d.address,confirmations]);
      if (Number.isFinite(received) && Math.round(received*1e8) >= d.amount*100)
        sql.prepare("UPDATE mining_deposits SET confirmed=?,reviewer='dogecoin-core' WHERE id=? AND confirmed IS NULL").run(Date.now(),d.id);
    }
    await scanDeposits();
    await broadcast();
  }
  return {accountAddress,invoice,approve,poll,confirmations};
}

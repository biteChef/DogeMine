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
    await broadcast();
  }
  return {invoice,approve,poll,confirmations};
}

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
  function chainState(info) {
    if(info.chain!==chain)return 'Wrong network';
    if(!info.pruned)return 'Pruning disabled';
    if(!info.blocks || info.blocks!==info.headers || info.initialblockdownload)return 'Synchronizing';
    if(!(info.mediantime>Date.now()/1000-3600))return 'Chain tip is stale';
    return 'Synchronized';
  }
  async function ready() {
    const state=chainState(await rpc('getblockchaininfo'));
    if(state!=='Synchronized')throw Error('Dogecoin node: '+state);
    if(anchor && !(await rpc('validateaddress',[anchor])).ismine)throw Error('Incorrect Dogecoin wallet');
  }
  async function status() {
    let info;
    try {info=await rpc('getblockchaininfo')}
    catch {return {checked:Date.now(),reachable:false}}
    const result={reachable:true,network:info.chain,blocks:info.blocks,headers:info.headers,
      pruned:info.pruned,state:chainState(info),wallet:'Unavailable'};
    try {
      const [wallet,address]=await Promise.all([rpc('getwalletinfo'),rpc('validateaddress',[anchor])]);
      if(!address.ismine)result.wallet='Wallet mismatch';
      else result.wallet=wallet.unlocked_until!==undefined && wallet.unlocked_until<=Date.now()/1000?'Locked':'Signing available';
    } catch { /* The chain RPC can succeed even when wallet RPCs are unavailable. */ }
    return {...result,checked:Date.now()};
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
          sql.prepare('INSERT INTO mining_deposits(id,owner,amount,created,confirmed,reviewer,sponsor,price,days,daily,commission) VALUES(?,?,?,?,NULL,NULL,?,?,?,?,?)')
            .run(id,account.owner,amount,now,sponsor??null,terms.price,terms.days,terms.daily,terms.commission);
          sql.prepare("UPDATE mining_deposits SET confirmed=?,reviewer='dogecoin-core' WHERE id=?").run(now,id);
          remaining-=amount;
        }
      }
      sql.prepare('INSERT OR REPLACE INTO core_scan VALUES(1,?)').run(batch.lastblock);
      sql.exec('COMMIT');
    } catch(error){sql.exec('ROLLBACK');throw error}
  }
  function approve(ids, reviewer, now) {
    const selected=Array.isArray(ids)?ids:[ids];
    const find=sql.prepare('SELECT status FROM mining_withdrawals WHERE id=?');
    const update=sql.prepare("UPDATE mining_withdrawals SET status='Approved',reviewer=?,reviewed=? WHERE id=? AND status='Pending'");
    sql.exec('BEGIN IMMEDIATE');
    try {
      if(selected.some(id=>!['Pending','Approved','Sending','Paid'].includes(find.get(id)?.status))){
        sql.exec('ROLLBACK');
        return false;
      }
      for(const id of selected)update.run(reviewer,now,id);
      sql.exec('COMMIT');
      return true;
    } catch(error){sql.exec('ROLLBACK');throw error}
  }

  function claimBatch() {
    sql.exec('BEGIN IMMEDIATE');
    try {
      let batch=sql.prepare('SELECT * FROM core_batches WHERE finished=0').get();
      if(!batch){
        // Resume any pre-upgrade single payout first, including its original signed bytes.
        const legacy=sql.prepare("SELECT id FROM mining_withdrawals WHERE status='Sending' AND batch_id IS NULL LIMIT 1").get();
        const limit=sql.prepare('SELECT payout_batch_size FROM mining_settings ORDER BY revision DESC LIMIT 1').get()?.payout_batch_size??30;
        const rows=legacy?[legacy]:sql.prepare(`SELECT w.id FROM mining_withdrawals w WHERE w.status='Approved'
          AND COALESCE((SELECT status FROM account_status WHERE account=w.owner ORDER BY seq DESC LIMIT 1),'Active')<>'Frozen'
          ORDER BY w.created,w.id LIMIT ?`).all(limit);
        if(rows.length){
          const signed=legacy && sql.prepare('SELECT raw,txid FROM core_payouts WHERE withdrawal=?').get(legacy.id);
          batch={id:crypto.randomUUID(),raw:signed?.raw??null,txid:signed?.txid??null};
          sql.prepare('INSERT INTO core_batches(id,raw,txid) VALUES(?,?,?)').run(batch.id,batch.raw,batch.txid);
          const assign=sql.prepare("UPDATE mining_withdrawals SET batch_id=?,status='Sending' WHERE id=?");
          for(const row of rows)assign.run(batch.id,row.id);
        }
      }
      sql.exec('COMMIT');
      return batch;
    } catch(error){sql.exec('ROLLBACK');throw error}
  }

  async function broadcast() {
    let batch=claimBatch();
    if(!batch)return;
    const rows=sql.prepare('SELECT address,amount FROM mining_withdrawals WHERE batch_id=? ORDER BY id').all(batch.id);
    if(!batch.raw){
      const amounts=new Map();
      for(const row of rows)amounts.set(row.address,(amounts.get(row.address)??0)+row.amount);
      const outputs=Object.fromEntries(Array.from(amounts,([address,micro])=>[address,micro/1e6]));
      const unsigned=await rpc('createrawtransaction',[[],outputs]);
      const funded=await rpc('fundrawtransaction',[unsigned]);
      const signed=await rpc('signrawtransaction',[funded.hex]);
      if(!signed.complete)throw Error('Payout requires an unlocked signing wallet');
      const {txid}=await rpc('decoderawtransaction',[signed.hex]);
      if(!/^[a-f0-9]{64}$/.test(txid))throw Error('Invalid signed transaction');
      sql.prepare('UPDATE core_batches SET raw=?,txid=? WHERE id=? AND raw IS NULL').run(signed.hex,txid,batch.id);
      batch=sql.prepare('SELECT * FROM core_batches WHERE id=?').get(batch.id);
      if(batch.finished)return;
    }
    try {
      if(await rpc('sendrawtransaction',[batch.raw])!==batch.txid)throw Error('Unexpected txid');
    } catch(error){
      const existing=await rpc('gettransaction',[batch.txid]);
      if(existing.txid!==batch.txid || !(existing.confirmations>=1))throw error;
    }
    sql.exec('BEGIN IMMEDIATE');
    try {
      // receipt is unique in older ledgers. Every member also carries the shared on-chain txid.
      sql.prepare(`UPDATE mining_withdrawals SET status='Paid',chain_txid=?,
        receipt=CASE WHEN ?=1 THEN ? ELSE ?||':'||id END WHERE batch_id=? AND status='Sending'`)
        .run(batch.txid,rows.length,batch.txid,batch.txid,batch.id);
      sql.prepare('UPDATE core_batches SET finished=1 WHERE id=?').run(batch.id);
      sql.exec('COMMIT');
    } catch(error){sql.exec('ROLLBACK');throw error}
  }
  async function poll() {
    await ready();
    for (const row of sql.prepare('SELECT id FROM external_deposits WHERE confirmed IS NULL AND id NOT IN (SELECT deposit FROM core_invoices)').all()) await invoice(row.id);
    const pending = sql.prepare('SELECT d.id,d.amount,i.address FROM external_deposits d JOIN core_invoices i ON i.deposit=d.id WHERE d.confirmed IS NULL').all();
    for (const d of pending) {
      const received = await rpc('getreceivedbyaddress',[d.address,confirmations]);
      if (Number.isFinite(received) && Math.round(received*1e8) >= d.amount*100)
        sql.prepare("UPDATE mining_deposits SET confirmed=?,reviewer='dogecoin-core' WHERE id=? AND confirmed IS NULL").run(Date.now(),d.id);
    }
    await scanDeposits();
    await broadcast();
  }
  return {accountAddress,invoice,approve,poll,status,confirmations};
}

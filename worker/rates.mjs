export const initialTerms={revision:0,mode:'fixed',minutes:20,price:1000000,days:365,daily:2850,commission:500,credit:60,otp_hour:5,pending_deposits:3,min_withdraw:100000,daily_withdraw:10000000000,session_days:30,wallet_login:1,wallet_verify:0,deposits_open:1,issue_addresses:1,withdrawals_open:1,auto_withdraw_limit:0,payout_batch_size:30};
// Allowed ledger credit periods in minutes (30 min … daily).
export const creditPeriods=[30,60,120,240,360,720,1440];
// Routine settlement credits earnings up to the most recent period boundary (UTC-aligned),
// so each contract adds at most one ledger entry per period.
export function creditPoint(terms,now){const p=(terms.credit||60)*60000;return Math.floor(now/p)*p}
export async function ledgerTerms(db){
  return await db.prepare('SELECT revision,mode,minutes,price,days,daily,commission,credit,otp_hour,pending_deposits,min_withdraw,daily_withdraw,session_days,wallet_login,wallet_verify,deposits_open,issue_addresses,withdrawals_open,auto_withdraw_limit,payout_batch_size FROM mining_settings ORDER BY revision DESC LIMIT 1').bind().first()||initialTerms;
}
export async function verifiedBlock(send=fetch,now=Date.now()){
  async function read(url){
    const r=await send(url,{signal:AbortSignal.timeout(8000)});
    if(!r.ok)throw Error('Provider unavailable');
    return r.json();
  }
  const block=await read('https://api.bitcore.io/api/DOGE/mainnet/block/tip');
  const bits=block.bits, exponent=Math.floor(bits/2**24),mantissa=bits%2**24,age=now-Date.parse(block.time);
  if(block.chain!=='DOGE'||block.network!=='mainnet'||!block.processed||!Number.isSafeInteger(block.height)||block.height<1||!/^[0-9a-f]{64}$/.test(block.hash)||!Number.isInteger(bits)||exponent<3||exponent>32||mantissa<=0||mantissa>=0x800000||!Number.isFinite(age)||age>3600000||age< -600000)throw Error('Invalid or stale Dogecoin block');
  const target=mantissa*2**(8*(exponent-3)),difficulty=65535*2**208/target;
  let sources='Bitcore + BlockCypher';
  try{
    const check=await read('https://api.blockcypher.com/v1/doge/main/blocks/'+block.hash+'?limit=1');
    if(check.hash!==block.hash||check.height!==block.height||check.bits!==bits)throw Error('Block mismatch');
  }catch{
    const {data}=await read('https://api.blockchair.com/dogecoin/stats');
    if(data?.best_block_hash!==block.hash||data.best_block_height!==block.height||Math.abs(data.difficulty/difficulty-1)>0.000001||!(data.difficulty>0))throw Error('Awaiting matching Dogecoin block and difficulty');
    sources='Bitcore + Blockchair';
  }
  return {height:block.height,hash:block.hash,difficulty,rate:1e12*86400*10000*(target+1)/2**256,sources};
}
export async function pollRates(db,terms,send=fetch){
  if(terms.mode!=='network')return;
  const claim=crypto.randomUUID(),now=Date.now();
  const q=(sql,...args)=>db.prepare(sql).bind(...args);
  const lease=await q('UPDATE mining_poll SET claim=?,next_check=? WHERE singleton=1 AND next_check<=? AND (SELECT MAX(revision) FROM mining_settings)=?',claim,now+60000,now,terms.revision).run();
  if(!(lease.meta?.changes??lease.changes))return;
  try{
    const sample=await verifiedBlock(send),at=Date.now();
    await db.batch([
      q("INSERT INTO mining_rates(effective,mode,rate,expires,height,hash,difficulty,sources,revision) SELECT ?,'network',?,?,?,?,?,?,? FROM mining_poll WHERE claim=?",at,sample.rate,at+terms.minutes*120000,sample.height,sample.hash,sample.difficulty,sample.sources,terms.revision,claim),
      q('UPDATE mining_poll SET claim=NULL,next_check=?,issue=NULL WHERE claim=?',at+terms.minutes*60000,claim)
    ]);
  }catch{await q("UPDATE mining_poll SET issue='Verification pending',claim=NULL WHERE claim=?",claim).run()}
}
// A fixed contract rate applies until the first mode change. Sum all later
// intervals at their recorded rates, clipping each one to the contract term.
export function settlement(db,owner,now){
  return db.prepare(`WITH
    contracts AS (SELECT * FROM mining_contracts WHERE owner=?2),
    events AS (
      SELECT deposit, start AS at, 0 AS seq, 'Release' AS action, NULL AS until_at FROM contracts
      UNION ALL SELECT contract,at,seq,action,until_at FROM contract_actions JOIN contracts ON deposit=contract WHERE at<=?1
    ), states AS (
      SELECT *, LEAD(at,1,?1) OVER(PARTITION BY deposit ORDER BY at,seq) AS stop FROM events
    ), running AS (
      SELECT c.deposit,c.mh,c.daily,MAX(c.start,s.at,COALESCE(s.until_at,s.at)) AS lo,MIN(c.end,s.stop,?1) AS hi
      FROM contracts c JOIN states s USING(deposit) WHERE action IN ('Release','Lock')
    ), rates AS (
      SELECT 0 AS seq,0 AS effective,'fixed' AS mode,NULL AS rate,NULL AS expires
      UNION ALL SELECT seq,effective,mode,rate,expires FROM mining_rates WHERE effective<=?1
    ), periods AS (
      SELECT *,LEAD(effective,1,?1) OVER(ORDER BY effective,seq) AS stop FROM rates
    ), totals AS MATERIALIZED (
      SELECT deposit,CAST(SUM(MAX(0,MIN(hi,stop,COALESCE(expires,stop))-MAX(lo,effective))*
        (mh/86400000.0)*CASE WHEN mode='fixed' THEN daily ELSE COALESCE(rate,0) END) AS INTEGER) AS earned
      FROM running JOIN periods ON hi>effective AND lo<stop GROUP BY deposit
    ) UPDATE mining_contracts SET credited=totals.earned,settled=MAX(settled,?1) FROM totals WHERE mining_contracts.deposit=totals.deposit AND credited<totals.earned`).bind(now,owner);
}

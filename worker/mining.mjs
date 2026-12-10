import {ledgerTerms,pollRates,settlement,creditPoint,creditPeriods} from './rates.mjs';
import {staffRole,accountState,socialSettings} from './admin.mjs';
const dogeAlphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

async function dogeMainnetAddress(address) {
  if (address.length !== 34) return false;
  let number = 0n;
  for (const character of address) {
    const digit = dogeAlphabet.indexOf(character);
    if (digit < 0) return false;
    number = number * 58n + BigInt(digit);
  }
  const bytes = new Uint8Array(25);
  for (let i = bytes.length - 1; i >= 0; i--) {
    bytes[i] = Number(number & 255n);
    number >>= 8n;
  }
  if (number || ![30, 22].includes(bytes[0])) return false;
  const first = await crypto.subtle.digest('SHA-256', bytes.slice(0, 21));
  const checksum = new Uint8Array(await crypto.subtle.digest('SHA-256', first));
  return bytes.slice(21).every((value, i) => value === checksum[i]);
}

const units=1000000;
function microAmount(value){
  const text=String(value);
  if(!/^\d{1,7}(\.\d{1,6})?$/.test(text))return 0;
  const n=Math.round(Number(text)*units);
  return n>0&&n<=1e12?n:0;
}
export async function sharedMining(req,env,user,route,now){
  const query=(sql,...args)=>env.DB.prepare(sql).bind(...args);
  const list=async(sql,...args)=>(await query(sql,...args).all()).results;
  const role=await staffRole(env,user),admin=role==='Owner',staff=Boolean(role);
  const ownerOnly=()=>result({error:role?'Your '+role+' role cannot do this. Ask the owner.':'Owner permission required.'},403);
  const data=req.method==='POST'?await req.json().catch(()=>({})):{}; 
  const id=data.id;
  const result=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
  if(req.method==='POST'&&!/^[a-f0-9-]{36}$/.test(String(id)))return result({error:'Invalid request reference.'},400);
  let terms=await ledgerTerms(env.DB);
  const settle=settlement(env.DB,user.id,now);// full settlement, used before withdrawals
  const contractView=`SELECT c.*, a.seq AS version,a.action,a.until_at,a.at AS changed,a.reason FROM mining_contracts c LEFT JOIN contract_actions a ON a.seq=(SELECT MAX(seq) FROM contract_actions WHERE contract=c.deposit)`;
  if(route==='/api/mining/contract'){
    if(!admin)return ownerOnly();
    const {contract,action,days,version}=data,reason=String(data.reason||'').trim();
    if(!['Pause','Hold','Lock','Release','Delete'].includes(action)||!reason||reason.length>200||!Number.isSafeInteger(version)||action==='Lock'&&(!Number.isInteger(days)||days<1||days>36500))return result({error:'Invalid contract action or reason.'},400);
    const c=await query(contractView+' WHERE c.deposit=?',contract).first();
    if(!c)return result({error:'Unknown contract.'},404);
    const stopped=['Hold','Pause'].includes(c.action)||c.action==='Lock'&&c.until_at>now;
    const eligible=c.action!=='Delete'&&(action==='Delete'||(action==='Release'?stopped:!stopped&&now<c.end));
    if(eligible)await query(`INSERT INTO contract_actions(request,contract,action,at,until_at,actor,reason)
      SELECT ?,?,?,?,?,?,? WHERE COALESCE((SELECT MAX(seq) FROM contract_actions WHERE contract=?),0)=?
      ON CONFLICT(request) DO NOTHING`,id,contract,action,now,action==='Lock'?now+days*86400000:null,user.id,reason,contract,version).run();
    if(!await query('SELECT seq FROM contract_actions WHERE request=? AND contract=? AND action=? AND actor=?',id,contract,action,user.id).first())return result({error:'Contract changed. Refresh and check its status.'},409);
    await settlement(env.DB,c.owner,creditPoint(terms,now)).run();
  }else if(route==='/api/mining/settings'){
    if(!admin)return ownerOnly();
    const {mode,minutes,price,days,daily,commission}=data,credit=data.credit??terms.credit??60;
    const limits={otp_hour:data.otp_hour??terms.otp_hour,pending_deposits:data.pending_deposits??terms.pending_deposits,min_withdraw:data.min_withdraw??terms.min_withdraw,daily_withdraw:data.daily_withdraw??terms.daily_withdraw,session_days:data.session_days??terms.session_days,wallet_login:data.wallet_login??terms.wallet_login,wallet_verify:data.wallet_verify??terms.wallet_verify,deposits_open:data.deposits_open??terms.deposits_open??1};
    const issueAddresses=data.issue_addresses??terms.issue_addresses, withdrawalsOpen=data.withdrawals_open??terms.withdrawals_open;
    if(![0,1].includes(issueAddresses)||![0,1].includes(withdrawalsOpen))return result({error:'Invalid payment controls.'},400);
    const between=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
    if(!['fixed','network'].includes(mode)||!between(minutes,1,1440)||!between(price,1,1e12)||!between(days,1,36500)||!between(daily,0,1e9)||!between(commission,0,10000)||!creditPeriods.includes(credit))return result({error:'Invalid contract settings.'},400);
    const automatic=data.auto_withdraw_limit??terms.auto_withdraw_limit,batchSize=data.payout_batch_size??terms.payout_batch_size;
    if(!between(automatic,0,1e12)||!between(batchSize,1,100))return result({error:'Invalid automatic approval limit or payout batch size.'},400);
    if(!between(limits.otp_hour,1,100)||!between(limits.pending_deposits,1,100)||!between(limits.min_withdraw,0,1e12)||!between(limits.daily_withdraw,1,1e15)||!between(limits.session_days,1,365)||limits.min_withdraw>limits.daily_withdraw||![0,1].includes(limits.wallet_login)||![0,1].includes(limits.wallet_verify)||![0,1].includes(limits.deposits_open))return result({error:'Invalid limits.'},400);
    await query('INSERT INTO mining_settings(request_id,actor,changed,mode,minutes,price,days,daily,commission,credit,otp_hour,pending_deposits,min_withdraw,daily_withdraw,session_days,wallet_login,wallet_verify,deposits_open,issue_addresses,withdrawals_open,auto_withdraw_limit,payout_batch_size) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE COALESCE((SELECT MAX(revision) FROM mining_settings),0)=? ON CONFLICT(request_id) DO NOTHING',id,user.id,now,mode,minutes,price,days,daily,commission,credit,limits.otp_hour,limits.pending_deposits,limits.min_withdraw,limits.daily_withdraw,limits.session_days,limits.wallet_login,limits.wallet_verify,limits.deposits_open,issueAddresses,withdrawalsOpen,automatic,batchSize,data.revision).run();
    if(!await query('SELECT revision FROM mining_settings WHERE request_id=?',id).first())return result({error:'Settings changed. Refresh and retry.'},409);
    terms=await ledgerTerms(env.DB);
  }else if(route==='/api/mining/deposit'){
    if(env.core)return result({error:'Send DOGE to your account deposit address.'},409);
    if(!terms.deposits_open&&!await query('SELECT id FROM external_deposits WHERE id=?',id).first())return result({error:'Deposit requests are paused right now. Please check back later.'},403);
    const amount=microAmount(data.amount);
    if(!amount)return result({error:'Enter a positive amount up to 1,000,000 DOGE with at most six decimals.'},400);
    const state=await accountState(env.DB,user.id);
    if(state.status==='Frozen')return result({error:'Your account is frozen: '+state.reason+'. Contact support from the Help page.'},423);
    if(!await query('SELECT id FROM external_deposits WHERE id=?',id).first()){
      const pending=(await query('SELECT COUNT(*) AS n FROM external_deposits WHERE owner=? AND confirmed IS NULL',user.id).first()).n;
      if(pending>=terms.pending_deposits)return result({error:'You already have '+pending+' deposit request'+(pending===1?'':'s')+' awaiting confirmation. Please wait for them to be confirmed.'},429);
    }
    const sponsor=String(data.sponsor||'').trim();
    if(sponsor&&(sponsor===user.id||!await query('SELECT id FROM accounts WHERE id=?',sponsor).first()))return result({error:'Unknown or self referral.'},400);
    await env.DB.batch([
      query('INSERT INTO mining_referrals VALUES(?,?) ON CONFLICT(owner) DO NOTHING',user.id,sponsor||null),
      query('INSERT INTO mining_deposits(id,owner,amount,created,confirmed,reviewer,sponsor,price,days,daily,commission) SELECT ?,?,?,?,NULL,NULL,sponsor,?,?,?,? FROM mining_referrals WHERE owner=? ON CONFLICT(id) DO NOTHING',id,user.id,amount,now,terms.price,terms.days,terms.daily,terms.commission,user.id)
    ]);
    if(!await query('SELECT id FROM external_deposits WHERE id=? AND owner=? AND amount=?',id,user.id,amount).first())return result({error:'Request reference already used.'},409);
  }else if(route==='/api/mining/purchase'){
    const amount=microAmount(data.amount);
    if(!amount)return result({error:'Enter a positive amount up to 1,000,000 DOGE with at most six decimals.'},400);
    const purchase=()=>query("SELECT owner,amount FROM mining_deposits WHERE id=? AND funding='balance'",id).first();
    const previous=await purchase();
    if(!previous){
      if(data.revision!==terms.revision)return result({error:'Mining terms changed. Refresh your wallet and review the new terms.'},409);
      if((await accountState(env.DB,user.id)).status==='Frozen')return result({error:'Purchases are paused while your account is frozen.'},423);
      // Settle earnings and buy in one transaction. The trigger starts the contract and debits the balance.
      await env.DB.batch([settle,query(`INSERT INTO mining_deposits(id,owner,amount,created,sponsor,price,days,daily,commission,funding)
        SELECT ?1,?2,?3,?4,(SELECT sponsor FROM mining_referrals WHERE owner=?2),?5,?6,?7,?8,'balance'
        WHERE (SELECT COALESCE(SUM(amount_micro),0) FROM demo_ledger WHERE account_id=?2)>=?3
        AND (SELECT COALESCE(MAX(revision),0) FROM mining_settings)=?9
        AND COALESCE((SELECT status FROM account_status WHERE account=?2 ORDER BY seq DESC LIMIT 1),'Active')<>'Frozen'
        ON CONFLICT(id) DO NOTHING`,id,user.id,amount,now,terms.price,terms.days,terms.daily,terms.commission,terms.revision)]);
    }
    const bought=previous||await purchase();
    if(bought?.owner!==user.id||bought.amount!==amount)return result({error:'Purchase could not be completed. Refresh and check your available balance and terms.'},409);
  }else if(route==='/api/mining/withdraw'){
    const amount=microAmount(data.amount),address=user.wallet||String(data.address||'').trim();
    if(user.wallet&&data.address&&String(data.address).trim()!==user.wallet)return result({error:'Wallet accounts can only withdraw to their sign-in address.'},400);
    if(!amount||!await dogeMainnetAddress(address))return result({error:'Enter a valid amount and Dogecoin mainnet address.'},400);
    const state=await accountState(env.DB,user.id);
    if(state.status==='Frozen')return result({error:'Your account is frozen: '+state.reason+'. Contact support from the Help page.'},423);
    const fresh=!await query('SELECT id FROM mining_withdrawals WHERE id=?',id).first(),since=now-86400000;
    const usedToday=async()=>(await query("SELECT COALESCE(SUM(amount),0) AS n FROM mining_withdrawals WHERE owner=? AND created>? AND status<>'Declined'",user.id,since).first()).n;
    if(fresh&&!terms.withdrawals_open)return result({error:'New withdrawal requests are temporarily paused.'},403);
    if(fresh&&amount<terms.min_withdraw)return result({error:'The minimum withdrawal is '+(terms.min_withdraw/units).toFixed(6)+' DOGE.'},400);
    if(fresh&&await usedToday()+amount>terms.daily_withdraw)return result({error:'This exceeds the daily withdrawal limit of '+(terms.daily_withdraw/units).toFixed(6)+' DOGE. Available in the next 24 hours: '+(Math.max(0,terms.daily_withdraw-await usedToday())/units).toFixed(6)+' DOGE.'},429);
    await env.DB.batch([settle,query(`INSERT INTO mining_withdrawals(id,owner,amount,address,created) SELECT ?,?,?,?,?
      WHERE COALESCE((SELECT withdrawals_open FROM mining_settings ORDER BY revision DESC LIMIT 1),1)=1 AND (SELECT COALESCE(SUM(amount_micro),0) FROM demo_ledger WHERE account_id=?)>=?
      AND (SELECT COALESCE(SUM(amount),0) FROM mining_withdrawals WHERE owner=? AND created>? AND status<>'Declined')+?<=? ON CONFLICT(id) DO NOTHING`,id,user.id,amount,address,now,user.id,amount,user.id,since,amount,terms.daily_withdraw)]);
    if(!await query('SELECT id FROM mining_withdrawals WHERE id=? AND owner=? AND amount=? AND address=?',id,user.id,amount,address).first())return result({error:'Insufficient available balance or conflicting request.'},409);
  }else if(route==='/api/mining/review'){
    if(!admin)return ownerOnly();
    if(data.action==='Approve selected'){
      if(!env.core)return result({error:'Dogecoin Core payments must be enabled.'},400);
      const ids=data.withdrawals;
      if(!Array.isArray(ids)||ids.length<1||ids.length>100||ids.some(x=>typeof x!=='string'||!(/^[a-f0-9-]{36}$/).test(x))||new Set(ids).size!==ids.length)
        return result({error:'Choose 1 to 100 distinct withdrawal requests.'},400);
      if(!await env.core.approve(ids,user.id,now))return result({error:'A selected withdrawal is missing or declined. Refresh and review your selection.'},409);
    }else if(env.core && data.action==='Paid'){
      if(!await env.core.approve(id,user.id,now))return result({error:'Withdrawal is missing or declined.'},409);
    }else if(data.action==='Confirm'){
      if(env.core)return result({error:'Deposits are verified by Dogecoin Core.'},403);
      await query('UPDATE mining_deposits SET confirmed=?,reviewer=? WHERE id=? AND confirmed IS NULL',now,user.id,id).run();
      if(!await query('SELECT id FROM external_deposits WHERE id=? AND confirmed IS NOT NULL',id).first())return result({error:'Unknown deposit.'},404);
    }else{
      const receipt=String(data.receipt||'').trim();
      if(!['Paid','Declined'].includes(data.action)||data.action==='Paid'&&(!receipt||receipt.length>150))return result({error:'A payment reference is required to mark a request paid.'},400);
      await query("UPDATE mining_withdrawals SET status=?,reviewer=?,reviewed=?,receipt=? WHERE id=? AND status='Pending' AND NOT EXISTS (SELECT 1 FROM mining_withdrawals WHERE receipt=?)",data.action,user.id,now,data.action==='Paid'?receipt:null,id,data.action==='Paid'?receipt:null).run();
      if(!await query('SELECT id FROM mining_withdrawals WHERE id=? AND status=? AND receipt IS ?',id,data.action,data.action==='Paid'?receipt:null).first())return result({error:'Request already reviewed or reference already used.'},409);
    }
  }else if(route!=='/api/mining')return result({error:'Unknown operation.'},404);
  await pollRates(env.DB,terms);
  await settlement(env.DB,user.id,creditPoint(terms,now)).run();
  const ledger=await list('SELECT * FROM demo_ledger WHERE account_id=? ORDER BY created_at DESC,rowid DESC',user.id);
  const rate=await query('SELECT * FROM mining_rates ORDER BY seq DESC LIMIT 1').first();
  const poll=await query('SELECT issue,next_check FROM mining_poll WHERE singleton=1').first();
  const support=await query("SELECT COUNT(*) AS answered FROM support_tickets WHERE owner=? AND status='Answered'",user.id).first();
  const notifications=await list('SELECT id,kind,title,body,link,created,read_at FROM notifications WHERE account=? ORDER BY created DESC LIMIT 50',user.id);
  const unread=(await query('SELECT COUNT(*) AS n FROM notifications WHERE account=? AND read_at IS NULL',user.id).first()).n;
  const account=await accountState(env.DB,user.id);
  let depositAddress=null;
  if(env.core && account.status!=='Frozen'){
    try{depositAddress=await env.core.accountAddress(user.id,decodeURIComponent(req.headers.get('X-DogeMine-Referral')||''))}
    catch{console.warn('Unable to load account deposit address')}
  }
  if(env.previewDepositAddress && account.status!=='Frozen')depositAddress=env.previewDepositAddress(user.id);
  return result({social:await socialSettings(env.DB),depositAddress,depositPreview:Boolean(env.previewDepositAddress),livePayments:Boolean(env.core),confirmations:env.core?.confirmations,user,admin:staff,role,account,notifications,unread,terms,rate,poll,asOf:now,support,balance:ledger.reduce((sum,x)=>sum+x.amount_micro,0),ledger,
    contracts:await list(contractView+' WHERE c.owner=?',user.id),
    managed:staff?await list('SELECT m.*,(SELECT email FROM accounts WHERE id=m.owner) AS email FROM ('+contractView+') m ORDER BY m.start DESC'):[],
    deposits:await list(env.core?'SELECT d.*,i.address FROM external_deposits d LEFT JOIN core_invoices i ON i.deposit=d.id WHERE d.owner=? ORDER BY created DESC':'SELECT * FROM external_deposits WHERE owner=? ORDER BY created DESC',user.id),
    withdrawals:await list('SELECT * FROM mining_withdrawals WHERE owner=? ORDER BY created DESC',user.id),
    queue:staff?[...await list("SELECT d.id,d.amount,d.owner,a.email,'Deposit' AS kind FROM external_deposits d JOIN accounts a ON a.id=d.owner WHERE d.confirmed IS NULL"),...await list("SELECT w.id,w.amount,w.owner,a.email,w.address,'Withdrawal' AS kind FROM mining_withdrawals w JOIN accounts a ON a.id=w.owner WHERE w.status='Pending'")]:[]});
}

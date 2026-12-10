import {staffRole} from './admin.mjs';
// Personal data: "Export my data" and "Delete my account" (Account page).

export async function exportAccount(env,user,now){
  const db=env.DB,all=async(sql,...a)=>(await db.prepare(sql).bind(...a).all()).results,id=user.id;
  const account=await db.prepare('SELECT id,email,wallet,created_at,email_notifications FROM accounts WHERE id=?').bind(id).first();
  const tickets=await all('SELECT id,subject,category,status,created,updated FROM support_tickets WHERE owner=? ORDER BY created',id);
  const messages=await all(`SELECT m.ticket,CASE WHEN m.staff=1 THEN 'DogeMine support' ELSE 'You' END AS author,m.kind,m.body,m.created
    FROM support_messages m JOIN support_tickets t ON t.id=m.ticket WHERE t.owner=? ORDER BY m.created`,id);
  const data={
    format:'dogemine-personal-data',exported:new Date(now).toISOString(),
    account:{...account,signUp:account.wallet?'Dogecoin address':'Email'},
    referredBy:(await db.prepare('SELECT sponsor FROM mining_referrals WHERE owner=?').bind(id).first())?.sponsor||null,
    ledger:await all('SELECT reference,amount_micro,description,created_at FROM demo_ledger WHERE account_id=? ORDER BY created_at',id),
    deposits:await all('SELECT id,amount,created,confirmed,price,days,daily FROM external_deposits WHERE owner=? ORDER BY created',id),
    contracts:await all('SELECT deposit,mh,daily,start,end,credited FROM mining_contracts WHERE owner=? ORDER BY start',id),
    contractChanges:await all('SELECT a.contract,a.action,a.at,a.until_at,a.reason FROM contract_actions a JOIN mining_contracts c ON c.deposit=a.contract WHERE c.owner=? ORDER BY a.seq',id),
    withdrawals:await all('SELECT id,amount,address,created,status,reviewed,receipt,chain_txid FROM mining_withdrawals WHERE owner=? ORDER BY created',id),
    accountStatus:await all('SELECT status,reason,at FROM account_status WHERE account=? ORDER BY seq',id),
    supportTickets:tickets.map(t=>({...t,messages:messages.filter(m=>m.ticket===t.id).map(({ticket,...m})=>m)})),
    notifications:await all('SELECT kind,title,body,created,read_at,email_status FROM notifications WHERE account=? ORDER BY created',id),
    signedInDevices:await all('SELECT created,seen,expires_at,agent FROM sessions WHERE account_id=? AND expires_at>? ORDER BY seen DESC',id,now)
  };
  const name='dogemine-my-data-'+new Date(now).toISOString().slice(0,10)+'.json';
  return new Response(JSON.stringify(data,null,2),{headers:{'Content-Type':'application/json','Content-Disposition':'attachment; filename="'+name+'"','Cache-Control':'private, no-store'}});
}

// Permanently removes the account and everything that belongs to it, in one transaction.
// Other people's records keep only what is theirs (e.g. a referral commission they earned).
export async function deleteAccount(env,user,now){
  const role=await staffRole(env,user);
  if(role==='Owner')return {status:403,error:'The owner account can’t be deleted. Change DOGEMINE_OWNER_EMAIL first.'};
  if(role)return {status:403,error:'Ask the owner to remove you from the team before deleting your account.'};
  const db=env.DB,q=(sql,...a)=>db.prepare(sql).bind(...a),id=user.id;
  if(env.core && await q('SELECT 1 FROM core_addresses WHERE owner=? UNION ALL SELECT 1 FROM mining_deposits WHERE owner=? UNION ALL SELECT 1 FROM mining_withdrawals WHERE owner=? LIMIT 1',id,id,id).first())
    return {status:409,error:'Contact support to close an account with an issued Dogecoin address.'};
  const count=await q(`SELECT (SELECT COUNT(*) FROM demo_ledger WHERE account_id=?1)+(SELECT COUNT(*) FROM mining_deposits WHERE owner=?1)+(SELECT COUNT(*) FROM mining_withdrawals WHERE owner=?1)
    +(SELECT COUNT(*) FROM support_tickets WHERE owner=?1)+(SELECT COUNT(*) FROM notifications WHERE account=?1)+1 AS n`,id).first();
  await db.batch([
    q('DELETE FROM notifications WHERE account=?',id),
    q('DELETE FROM support_messages WHERE ticket IN (SELECT id FROM support_tickets WHERE owner=?) OR author=?',id,id),
    q('DELETE FROM support_tickets WHERE owner=?',id),
    q('DELETE FROM account_notes WHERE account=?',id),
    q('DELETE FROM account_status WHERE account=?',id),
    q('DELETE FROM ledger_adjustments WHERE account=?',id),
    q('DELETE FROM contract_actions WHERE contract IN (SELECT deposit FROM mining_contracts WHERE owner=?)',id),
    q('DELETE FROM mining_contracts WHERE owner=?',id),
    q('DELETE FROM mining_withdrawals WHERE owner=?',id),
    q('UPDATE mining_deposits SET sponsor=NULL WHERE sponsor=?',id),
    q('DELETE FROM mining_deposits WHERE owner=?',id),
    q('UPDATE mining_referrals SET sponsor=NULL WHERE sponsor=?',id),
    q('DELETE FROM mining_referrals WHERE owner=?',id),
    q('DELETE FROM demo_ledger WHERE account_id=?',id),
    q('DELETE FROM sessions WHERE account_id=?',id),
    q('DELETE FROM auth_requests WHERE email=?',user.wallet||user.email),
    q('DELETE FROM wallet_challenges WHERE address=?',user.wallet||''),
    q('DELETE FROM email_log WHERE recipient=?',user.email),
    q('INSERT INTO account_deletions(kind,at,rows) VALUES(?,?,?)',user.wallet?'wallet':'email',now,count.n),
    q('DELETE FROM accounts WHERE id=?',id)
  ]);
  return {status:200};
}

import {ledgerTerms,pollRates,settlement,creditPoint} from './rates.mjs';
import {runJobs} from './jobs.mjs';
import {emailConfig,sendEmail,renderEmail} from './email.mjs';
import {backupKeepDays,buildBackup,listBackups,readBackup} from './backups.mjs';
// Owner console (/api/admin*) and support tickets (/api/support*).
// Top-level names are prefixed because scripts/build.mjs concatenates modules.
const adminSupportCategories=['Deposit','Withdrawal','Mining','Referral','Account','Other'];
const adminUuid=/^[a-f0-9-]{36}$/;
function adminReply(body,status=200){return Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}})}
export function adminIsOwner(env,user){
  return Boolean(env.DOGEMINE_OWNER_EMAIL)&&String(user.email).toLowerCase()===env.DOGEMINE_OWNER_EMAIL.trim().toLowerCase();
}
// Staff roles. The owner is set by DOGEMINE_OWNER_EMAIL; Support and Viewer are granted in the console.
export async function staffRole(env,user){
  if(adminIsOwner(env,user))return 'Owner';
  const row=await env.DB.prepare('SELECT role FROM staff_events WHERE email=? ORDER BY seq DESC LIMIT 1').bind(String(user.email).toLowerCase()).first();
  return row&&row.role!=='Removed'?row.role:null;
}
const adminPermissions={view:['Owner','Support','Viewer'],support:['Owner','Support'],notes:['Owner','Support'],money:['Owner'],accounts:['Owner'],settings:['Owner'],staff:['Owner'],jobs:['Owner'],backup:['Owner']};
export async function socialSettings(db){
  return await db.prepare('SELECT revision,discord,telegram,x FROM social_settings ORDER BY revision DESC LIMIT 1').bind().first()
    || {revision:0,discord:'',telegram:'',x:''};
}
export async function accountState(db,account){
  const row=await db.prepare('SELECT status,reason,at FROM account_status WHERE account=? ORDER BY seq DESC LIMIT 1').bind(account).first();
  return row||{status:'Active',reason:null,at:null};
}
export async function adminStaffList(env){
  const {results}=await env.DB.prepare(`SELECT e.email,e.role,e.at,a.email AS actor_email,(SELECT id FROM accounts WHERE lower(email)=e.email LIMIT 1) AS account
    FROM staff_events e LEFT JOIN accounts a ON a.id=e.actor WHERE e.seq=(SELECT MAX(seq) FROM staff_events WHERE email=e.email) AND e.role<>'Removed' ORDER BY e.email`).bind().all();
  const owner=env.DOGEMINE_OWNER_EMAIL?.trim().toLowerCase();
  const ownerAccount=owner&&await env.DB.prepare('SELECT id FROM accounts WHERE lower(email)=? LIMIT 1').bind(owner).first();
  return [...(owner?[{email:owner,role:'Owner',at:null,actor_email:null,account:ownerAccount?.id||null}]:[]),...results.filter(r=>r.email!==owner)];
}
export async function notificationsRead(req,env,user,now){
  if(req.method!=='POST')return adminReply({error:'Method unavailable.'},405);
  const data=await req.json().catch(()=>({}));
  if(data.all)await env.DB.prepare('UPDATE notifications SET read_at=? WHERE account=? AND read_at IS NULL').bind(now,user.id).run();
  else await env.DB.prepare('UPDATE notifications SET read_at=? WHERE account=? AND id=? AND read_at IS NULL').bind(now,user.id,String(data.id||'')).run();
  return adminReply({unread:(await env.DB.prepare('SELECT COUNT(*) AS n FROM notifications WHERE account=? AND read_at IS NULL').bind(user.id).first()).n});
}
// Tables included in an owner backup (sessions and sign-in attempts are deliberately excluded).
export const adminBackupTables=['accounts','demo_ledger','mining_settings','mining_referrals','mining_deposits','mining_contracts','contract_actions','mining_withdrawals','mining_rates','mining_poll',
  'support_tickets','support_messages','ledger_adjustments','staff_events','account_status','account_notes','notifications','job_runs','backup_log','email_log','error_log','account_deletions','backup_runs','core_wallet','core_invoices','core_payouts','core_addresses','core_receipts','core_scan','core_batches','preview_addresses','social_settings'];
export const adminSchemaVersion='0017_balance_purchases';
function adminMicro(value,signed){
  const text=String(value??'').trim();
  if(!(signed?/^-?\d{1,7}(\.\d{1,6})?$/:/^\d{1,7}(\.\d{1,6})?$/).test(text))return 0;
  const n=Math.round(Number(text)*1e6);
  return Math.abs(n)<=1e12?n:0;
}
const adminText=(value,max)=>{const t=String(value??'').trim();return t&&t.length<=max?t:''};

// Every owner action, newest first, from the tables that already record them.
const adminAuditBase=`SELECT x.*,ae.email AS actor_email,ac.email AS account_email FROM (
  SELECT d.confirmed AS at,d.reviewer AS actor,'Deposit confirmed' AS action,'Deposits' AS area,d.id AS target,d.owner AS account,d.amount AS amount,NULL AS detail FROM external_deposits d WHERE d.confirmed IS NOT NULL
  UNION ALL SELECT w.reviewed,w.reviewer,'Withdrawal '||lower(w.status),'Withdrawals',w.id,w.owner,w.amount,CASE WHEN w.receipt IS NOT NULL THEN 'Reference '||w.receipt END FROM mining_withdrawals w WHERE w.reviewed IS NOT NULL
  UNION ALL SELECT c.at,c.actor,'Contract '||CASE c.action WHEN 'Delete' THEN 'retired' ELSE lower(c.action) END,'Contracts',c.contract,m.owner,NULL,c.reason||CASE WHEN c.until_at IS NOT NULL THEN ' · until '||datetime(c.until_at/1000,'unixepoch')||' UTC' ELSE '' END FROM contract_actions c JOIN mining_contracts m ON m.deposit=c.contract
  UNION ALL SELECT s.changed,s.actor,'Settings revision '||s.revision,'Settings',CAST(s.revision AS TEXT),NULL,NULL,printf('%s mode · %.6f DOGE per MH/s · %d days · %.6f DOGE/MH/s/day · %.2f%% referral · %d min refresh · credits every %d min · limits: %d codes/h, %d pending deposits, withdraw %.6f–%.6f DOGE per 24 h, %d-day sessions, wallet sign-in %s%s, deposit requests %s',s.mode,s.price/1e6,s.days,s.daily/1e6,s.commission/100.0,s.minutes,s.credit,s.otp_hour,s.pending_deposits,s.min_withdraw/1e6,s.daily_withdraw/1e6,s.session_days,CASE WHEN s.wallet_login THEN 'on' ELSE 'off' END,CASE WHEN s.wallet_login AND s.wallet_verify THEN ' (signed message required)' ELSE '' END,CASE WHEN s.deposits_open THEN 'on' ELSE 'paused' END) FROM mining_settings s
  UNION ALL SELECT changed,actor,'Social links updated','Settings',CAST(revision AS TEXT),NULL,NULL,NULL FROM social_settings
  UNION ALL SELECT a.created,a.actor,'Balance adjustment','Accounts',a.id,a.account,a.amount,a.reason FROM ledger_adjustments a
  UNION ALL SELECT m.created,m.author,CASE WHEN m.kind='Status' THEN 'Ticket '||lower(m.body) ELSE 'Support reply' END,'Support',m.ticket,t.owner,NULL,CASE WHEN m.kind='Message' THEN substr(m.body,1,140) END FROM support_messages m JOIN support_tickets t ON t.id=m.ticket WHERE m.staff=1
  UNION ALL SELECT s.at,s.actor,CASE s.status WHEN 'Frozen' THEN 'Account frozen' ELSE 'Account unfrozen' END,'Accounts',CAST(s.seq AS TEXT),s.account,NULL,s.reason FROM account_status s
  UNION ALL SELECT n.created,n.author,'Note added','Accounts',n.id,n.account,NULL,substr(n.body,1,140) FROM account_notes n
  UNION ALL SELECT e.at,e.actor,CASE e.role WHEN 'Removed' THEN 'Staff removed' ELSE 'Staff role: '||e.role END,'Team',e.email,NULL,NULL,e.email FROM staff_events e
  UNION ALL SELECT b.at,b.actor,CASE WHEN b.rows<0 THEN 'Stored backup downloaded' ELSE 'Backup downloaded' END,'System',CAST(b.seq AS TEXT),NULL,NULL,CASE WHEN b.rows>=0 THEN b.rows||' rows' END FROM backup_log b
  UNION ALL SELECT d.at,NULL,'Account deleted by user','Accounts',CAST(d.seq AS TEXT),NULL,NULL,CASE d.kind WHEN 'wallet' THEN 'Wallet' ELSE 'Email' END||' account · '||d.rows||' records removed' FROM account_deletions d
) x LEFT JOIN accounts ae ON ae.id=x.actor LEFT JOIN accounts ac ON ac.id=x.account`;


export async function adminApi(req,env,user,route,now){
  const role=await staffRole(env,user),may=p=>adminPermissions[p].includes(role);
  if(!role)return adminReply({error:'Owner permission required.'},403);
  const denied=()=>adminReply({error:'Your '+role+' role cannot do this. Ask the owner.'},403);
  const db=env.DB,q=(sql,...args)=>db.prepare(sql).bind(...args),all=async(sql,...args)=>(await q(sql,...args).all()).results;
  if(route==='/api/admin/backup'){
    if(!may('backup'))return denied();
    const key=new URL(req.url).searchParams.get('key');
    const file=(body,name)=>new Response(body,{headers:{'Content-Type':'application/json','Content-Disposition':'attachment; filename="'+name+'"','Cache-Control':'private, no-store'}});
    if(key){
      const body=await readBackup(env,key);
      if(!body)return adminReply({error:'That backup was not found.'},404);
      await q('INSERT INTO backup_log(actor,at,rows) VALUES(?,?,?)',user.id,now,-1).run();
      return file(body,key);
    }
    const {rows,body}=await buildBackup(env,now,user.email);
    await q('INSERT INTO backup_log(actor,at,rows) VALUES(?,?,?)',user.id,now,rows).run();
    return file(body,'dogemine-backup-'+new Date(now).toISOString().slice(0,19).replace(/[:T]/g,'-')+'.json');
  }
  if(req.method==='POST'){
    const data=await req.json().catch(()=>({}));
    if(!adminUuid.test(String(data.id)))return adminReply({error:'Invalid request reference.'},400);
    const perm={'/api/admin/support':'support','/api/admin/adjust':'money','/api/admin/staff':'staff','/api/admin/status':'accounts','/api/admin/note':'notes','/api/admin/jobs':'jobs','/api/admin/email-test':'settings','/api/admin/social':'settings'}[route];
    if(perm&&!may(perm))return denied();
    if(route==='/api/admin/social'){
      const hosts={discord:['discord.gg','discord.com'],telegram:['t.me','telegram.me'],x:['x.com','twitter.com']};
      const links=[];
      for(const [platform,domains] of Object.entries(hosts)){
        const raw=data[platform];
        if(typeof raw!=='string'||raw.length>2048)return adminReply({error:'Invalid '+platform+' link.'},400);
        if(!raw.trim()){links.push('');continue}
        const url=URL.parse(raw.trim());
        if(!url||url.protocol!=='https:'||url.username||url.password||url.port||!domains.includes(url.hostname.replace(/^www\./,'')))
          return adminReply({error:'Use an HTTPS link on '+domains.join(' or ')+'.'},400);
        links.push(url.href);
      }
      const saved=await q(`INSERT INTO social_settings(request_id,discord,telegram,x,actor,changed)
        SELECT ?,?,?,?,?,? WHERE ?=(SELECT COALESCE(MAX(revision),0) FROM social_settings)
        ON CONFLICT(request_id) DO NOTHING`,data.id,...links,user.id,now,data.revision??-1).run();
      if(!saved.meta.changes&&!await q('SELECT 1 FROM social_settings WHERE request_id=?',data.id).first())
        return adminReply({error:'Social links changed in another session. Reload Settings before saving.'},409);
    }else if(route==='/api/admin/staff'){
      const email=String(data.email||'').trim().toLowerCase(),r=data.role;
      if(email.length>254||!/^\S+@\S+\.\S+$/.test(email)||!['Support','Viewer','Removed'].includes(r))return adminReply({error:'Enter a valid email and role.'},400);
      if(env.DOGEMINE_OWNER_EMAIL&&email===env.DOGEMINE_OWNER_EMAIL.trim().toLowerCase())return adminReply({error:'The owner is set by DOGEMINE_OWNER_EMAIL and cannot be changed here.'},400);
      await q('INSERT INTO staff_events(request_id,email,role,actor,at) VALUES(?,?,?,?,?) ON CONFLICT(request_id) DO NOTHING',data.id,email,r,user.id,now).run();
    }else if(route==='/api/admin/status'){
      const account=String(data.account||''),status=data.status,reason=adminText(data.reason,200);
      if(!['Frozen','Active'].includes(status)||!reason)return adminReply({error:'Choose freeze or unfreeze and give a reason (shown to the user).'},400);
      if(!await q('SELECT id FROM accounts WHERE id=?',account).first())return adminReply({error:'Unknown account.'},404);
      if((await accountState(db,account)).status===status&&!await q('SELECT seq FROM account_status WHERE request_id=?',data.id).first())return adminReply({error:'The account is already '+(status==='Frozen'?'frozen':'active')+'.'},409);
      await q('INSERT INTO account_status(request_id,account,status,reason,actor,at) VALUES(?,?,?,?,?,?) ON CONFLICT(request_id) DO NOTHING',data.id,account,status,reason,user.id,now).run();
    }else if(route==='/api/admin/note'){
      const account=String(data.account||''),body=adminText(data.body,1000);
      if(!body)return adminReply({error:'Write a note of up to 1,000 characters.'},400);
      if(!await q('SELECT id FROM accounts WHERE id=?',account).first())return adminReply({error:'Unknown account.'},404);
      await q('INSERT INTO account_notes(id,account,body,author,created) VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING',data.id,account,body,user.id,now).run();
    }else if(route==='/api/admin/email-test'){
      const cfg=emailConfig(env);
      if(!cfg.configured)return adminReply({error:'Email is not configured yet. Set RESEND_API_KEY and DOGEMINE_EMAIL_FROM (see docs/email-setup.md).'},400);
      if(!/^\S+@\S+\.\S+$/.test(user.email))return adminReply({error:'Your account has no email address to send a test to.'},400);
      const mail=renderEmail(cfg,{title:'Test email',body:'Email delivery from DogeMine is working. Users will get notifications like this one.',link:'#admin/system',footer:'Sent from Admin → System → Email.'});
      const sent=await sendEmail(env,{to:user.email,...mail,key:'test/'+data.id});
      await q('INSERT INTO email_log(kind,recipient,subject,ok,detail,at) VALUES(?,?,?,?,?,?)','Test',user.email,mail.subject,sent.ok?1:0,sent.ok?(sent.id||null):sent.error,now).run();
      if(!sent.ok)return adminReply({error:'Sending failed: '+sent.error},502);
    }else if(route==='/api/admin/jobs'){
      await runJobs(env,'manual',now);
    }else if(route==='/api/admin/support'){
      const ticket=await q('SELECT id,status FROM support_tickets WHERE id=?',String(data.ticket||'')).first();
      if(!ticket)return adminReply({error:'Unknown ticket.'},404);
      const action=data.action,body=action==='Reply'?adminText(data.body,2000):action==='Close'?'Closed':action==='Reopen'?'Reopened':'';
      if(!body)return adminReply({error:action==='Reply'?'Write a reply of up to 2,000 characters.':'Unknown ticket action.'},400);
      if(action==='Close'&&ticket.status==='Closed'||action==='Reopen'&&ticket.status!=='Closed')return adminReply({error:'Ticket status already changed. Refresh and check.'},409);
      const status=action==='Reply'?'Answered':action==='Close'?'Closed':'Open';
      await db.batch([
        q("INSERT INTO support_messages(id,ticket,author,staff,kind,body,created) VALUES(?,?,?,1,?,?,?) ON CONFLICT(id) DO NOTHING",data.id,ticket.id,user.id,action==='Reply'?'Message':'Status',body,now),
        q('UPDATE support_tickets SET status=?,updated=? WHERE id=? AND EXISTS(SELECT 1 FROM support_messages WHERE id=? AND created=?)',status,now,ticket.id,data.id,now)
      ]);
    }else if(route==='/api/admin/adjust'){
      const amount=adminMicro(data.amount,true),reason=adminText(data.reason,200),account=String(data.account||'');
      if(!amount||!reason)return adminReply({error:'Enter a non-zero amount (up to six decimals) and a reason.'},400);
      if(!await q('SELECT id FROM accounts WHERE id=?',account).first())return adminReply({error:'Unknown account.'},404);
      if(amount<0)await settlement(db,account,now).run();// a deduction checks the fully settled balance
      await q(`INSERT INTO ledger_adjustments(id,account,amount,reason,actor,created) SELECT ?,?,?,?,?,?
        WHERE ?>0 OR (SELECT COALESCE(SUM(amount_micro),0) FROM demo_ledger WHERE account_id=?)>=? ON CONFLICT(id) DO NOTHING`,data.id,account,amount,reason,user.id,now,amount,account,-amount).run();
      if(!await q('SELECT id FROM ledger_adjustments WHERE id=?',data.id).first())return adminReply({error:'A deduction cannot exceed the account balance.'},409);
    }else return adminReply({error:'Unknown operation.'},404);
  }else if(route!=='/api/admin')return adminReply({error:'Unknown operation.'},404);

  return adminRead(req,env,user,role,may,now);
}

// ── Owner console reads ───────────────────────────────────────────────────
// One section per request (?view=…), with totals computed in SQL and lists paged on the server,
// so the console stays fast as accounts grow. Contracts are settled by background jobs, not here.
const adminPageSize=25;
// A contract is mining unless retired, on hold, expired, paused or locked (latest owner action wins).
const adminLatestAction='LEFT JOIN contract_actions ca ON ca.seq=(SELECT MAX(seq) FROM contract_actions WHERE contract=c.deposit)';
const adminState=`CASE WHEN ca.action='Delete' THEN 'Retired' WHEN ca.action='Hold' THEN 'On hold' WHEN c.end<=?1 THEN 'Expired'
  WHEN ca.action='Pause' THEN 'Paused' WHEN ca.action='Lock' AND ca.until_at>?1 THEN 'Locked' ELSE 'Mining' END`;
const adminContractView=`SELECT c.*,o.email,o.wallet,ca.seq AS version,ca.action,ca.until_at,ca.at AS changed,ca.reason,${adminState} AS state
  FROM mining_contracts c JOIN accounts o ON o.id=c.owner ${adminLatestAction}`;
const adminHashrate=`(SELECT COALESCE(SUM(c.mh),0) FROM mining_contracts c ${adminLatestAction} WHERE c.owner=a.id AND ${adminState}='Mining')`;
const adminAccountColumns=`a.id,a.email,a.wallet,a.created_at,COALESCE((SELECT SUM(amount_micro) FROM demo_ledger WHERE account_id=a.id),0) AS balance,
  (SELECT MAX(expires_at) FROM sessions WHERE account_id=a.id) AS session_expires,(SELECT sponsor FROM mining_referrals WHERE owner=a.id) AS sponsor,
  (SELECT COALESCE(SUM(amount),0) FROM external_deposits WHERE owner=a.id AND confirmed IS NOT NULL) AS deposited,
  (SELECT COALESCE(SUM(amount),0) FROM mining_withdrawals WHERE owner=a.id AND status='Paid') AS withdrawn,
  (SELECT COUNT(*) FROM support_tickets WHERE owner=a.id AND status<>'Closed') AS open_tickets,
  COALESCE((SELECT status FROM account_status WHERE account=a.id ORDER BY seq DESC LIMIT 1),'Active') AS status,
  (SELECT reason FROM account_status WHERE account=a.id ORDER BY seq DESC LIMIT 1) AS status_reason,${adminHashrate} AS hashrate`;

async function adminRead(req,env,user,role,may,now){
  // Numbered parameters (?1, ?2…) are shared between queries, so pass each query only as many as it uses.
  const used=sql=>{const n=[...sql.matchAll(/\?(\d+)/g)].map(m=>+m[1]);return n.length?Math.max(...n):(sql.match(/\?/g)||[]).length};
  const db=env.DB,url=new URL(req.url),p=k=>url.searchParams.get(k)||'',q=(sql,...a)=>db.prepare(sql).bind(...a.slice(0,used(sql)));
  const all=async(sql,...a)=>(await q(sql,...a).all()).results,one=(sql,...a)=>q(sql,...a).first();
  const view=p('view')||'overview',page=Math.max(0,parseInt(p('page'))||0),like=p('q').trim().toLowerCase(); // plain text search (no wildcards)
  // Paged list helper: wraps a base query, filters, orders and counts it.
  const paged=async(base,where,order,params)=>{
    const size=view==='withdrawals'&&env.core?Math.max(30,adminPageSize):adminPageSize;
    const rows=await all('SELECT * FROM ('+base+') x WHERE '+where+' ORDER BY '+order+' LIMIT '+size+' OFFSET '+page*size,...params);
    const total=(await one('SELECT COUNT(*) AS n FROM ('+base+') x WHERE '+where,...params)).n;
    return {rows,total,page,pageSize:size};
  };
  const terms=await ledgerTerms(db);
  const base={asOf:now,view,terms,owner:user,role,permissions:Object.keys(adminPermissions).filter(may),
    counts:await one(`SELECT (SELECT COUNT(*) FROM external_deposits WHERE confirmed IS NULL) AS deposits,(SELECT COUNT(*) FROM mining_withdrawals WHERE status='Pending') AS withdrawals,
      (SELECT COUNT(*) FROM support_tickets WHERE status='Open') AS tickets`),
    rate:await one('SELECT * FROM mining_rates ORDER BY seq DESC LIMIT 1'),poll:await one('SELECT issue,next_check FROM mining_poll WHERE singleton=1')};
  const auditBase='SELECT * FROM ('+adminAuditBase+')';
  let data;
  if(view==='overview'){
    const day=86400000,days=p('days')==='30'?30:14,tz=Math.max(-900,Math.min(900,parseInt(p('tz'))||0))*60000;
    const today=Math.floor((now+tz)/day),since=(today-days+1)*day-tz; // tz: browser's minutes east of UTC
    const fresh=terms.mode==='network'&&base.rate?.rate!=null&&base.rate.expires>now?base.rate.rate:null;
    const bucket=col=>'CAST(('+col+'+?2)/86400000 AS INTEGER)';
    data={
      days,since,firstDay:today-days+1,tzOffset:tz,
      kpis:await one(`SELECT (SELECT COUNT(*) FROM accounts) AS accounts,(SELECT COUNT(*) FROM accounts WHERE created_at>?2) AS newAccounts,
        (SELECT COALESCE(SUM(b),0) FROM (SELECT SUM(amount_micro) AS b FROM demo_ledger GROUP BY account_id) WHERE b>0) AS liabilities,
        (SELECT COUNT(*) FROM accounts a WHERE COALESCE((SELECT status FROM account_status WHERE account=a.id ORDER BY seq DESC LIMIT 1),'Active')='Frozen') AS frozen`,now,now-7*day),
      contracts:await one(`SELECT SUM(${adminState}='Mining') AS running,COALESCE(SUM(CASE WHEN ${adminState}='Mining' THEN c.mh END),0) AS hashrate,
        COALESCE(SUM(CASE WHEN ${adminState}='Mining' THEN c.mh*${fresh===null?(terms.mode==='fixed'?'c.daily':'0'):'?2'} END),0) AS payout,
        SUM(${adminState} IN ('Paused','On hold','Locked')) AS restricted,
        SUM(COALESCE(ca.action,'')<>'Delete' AND c.end>?1 AND c.end<?1+7*86400000) AS expiring,
        MIN(CASE WHEN COALESCE(ca.action,'')<>'Delete' AND c.end>?1 THEN c.end END) AS nextExpiry
        FROM mining_contracts c ${adminLatestAction}`,now,fresh??0),
      totals:await all('SELECT description,COUNT(*) AS count,SUM(amount_micro) AS amount FROM demo_ledger GROUP BY description'),
      pending:await one(`SELECT (SELECT COUNT(*) FROM external_deposits WHERE confirmed IS NULL) AS deposits,(SELECT COALESCE(SUM(amount),0) FROM external_deposits WHERE confirmed IS NULL) AS depositAmount,
        (SELECT MIN(created) FROM external_deposits WHERE confirmed IS NULL) AS oldestDeposit,(SELECT COUNT(*) FROM mining_withdrawals WHERE status='Pending') AS withdrawals,
        (SELECT COALESCE(SUM(amount),0) FROM mining_withdrawals WHERE status IN ('Pending','Approved','Sending')) AS withdrawalAmount,(SELECT MIN(created) FROM mining_withdrawals WHERE status='Pending') AS oldestWithdrawal,
        (SELECT COUNT(*) FROM mining_withdrawals WHERE status='Paid') AS paid,(SELECT COALESCE(SUM(amount),0) FROM mining_withdrawals WHERE status='Paid') AS paidAmount,
        (SELECT COUNT(*) FROM support_tickets WHERE status='Open') AS tickets,(SELECT MIN(updated) FROM support_tickets WHERE status='Open') AS oldestTicket`),
      flows:{
        deposits:await all('SELECT '+bucket('confirmed')+' AS d,SUM(amount) AS amount FROM external_deposits WHERE confirmed>=?1 GROUP BY 1',since,tz),
        withdrawals:await all("SELECT "+bucket('reviewed')+" AS d,SUM(amount) AS amount FROM mining_withdrawals WHERE status='Paid' AND reviewed>=?1 GROUP BY 1",since,tz),
        rewards:await all("SELECT "+bucket('created_at')+" AS d,SUM(amount_micro) AS amount FROM demo_ledger WHERE description='Mining reward' AND created_at>=?1 GROUP BY 1",since,tz)
      },
      recentAudit:await all(auditBase+' ORDER BY at DESC LIMIT 8'),
      topBalances:await all(`SELECT a.id,a.email,a.wallet,b.balance,${adminHashrate} AS hashrate FROM (SELECT account_id,SUM(amount_micro) AS balance FROM demo_ledger GROUP BY account_id HAVING balance>0 ORDER BY balance DESC LIMIT 5) b
        JOIN accounts a ON a.id=b.account_id ORDER BY b.balance DESC`,now),
      lastJob:await one('SELECT * FROM job_runs ORDER BY seq DESC LIMIT 1'),
      lastBackup:await one('SELECT MAX(at) AS at FROM (SELECT at FROM backup_log UNION ALL SELECT at FROM backup_runs WHERE ok=1)'),
      email:{configured:emailConfig(env).configured,failed24:(await one('SELECT COUNT(*) AS n FROM email_log WHERE ok=0 AND at>?',now-day)).n},
      errors24:(await one('SELECT COALESCE(SUM(count),0) AS n FROM error_log WHERE last_at>?',now-day)).n
    };
  }else if(view==='accounts'){
    data=await paged('SELECT '+adminAccountColumns+' FROM accounts a',"(?2='' OR instr(lower(email),?2)>0 OR instr(lower(id),?2)>0 OR instr(lower(COALESCE(wallet,'')),?2)>0) AND (?3<>'Frozen' OR status='Frozen')",'created_at DESC',[now,like,p('status')]);
  }else if(view==='account'){
    const id=p('id');
    // Bring this one account up to its last credit boundary so its page is current.
    await settlement(db,id,creditPoint(terms,now)).run();
    const account=await one('SELECT '+adminAccountColumns+' FROM accounts a WHERE a.id=?2',now,id);
    data={account,
      sponsor:account?.sponsor?await one('SELECT id,email,wallet FROM accounts WHERE id=?',account.sponsor):null,
      referred:account?await all('SELECT a.id,a.email,a.wallet FROM mining_referrals r JOIN accounts a ON a.id=r.owner WHERE r.sponsor=? ORDER BY a.created_at DESC LIMIT 100',id):[],
      contracts:await all(adminContractView+' WHERE c.owner=?2 ORDER BY c.start DESC',now,id),
      deposits:await all('SELECT * FROM external_deposits WHERE owner=? ORDER BY created DESC LIMIT 100',id),
      withdrawals:await all('SELECT * FROM mining_withdrawals WHERE owner=? ORDER BY created DESC LIMIT 100',id),
      tickets:await all('SELECT id,subject,status,updated FROM support_tickets WHERE owner=? ORDER BY updated DESC LIMIT 100',id),
      ledger:await all('SELECT * FROM demo_ledger WHERE account_id=? ORDER BY created_at DESC,rowid DESC LIMIT 200',id),
      notes:await all('SELECT n.*,a.email FROM account_notes n LEFT JOIN accounts a ON a.id=n.author WHERE n.account=? ORDER BY n.created DESC',id),
      statusHistory:await all('SELECT s.*,a.email FROM account_status s LEFT JOIN accounts a ON a.id=s.actor WHERE s.account=? ORDER BY s.seq DESC',id)};
  }else if(view==='deposits'){
    const f=p('filter')||'Pending';
    data=await paged(`SELECT d.*,a.email,a.wallet,s.email AS sponsor_email,r.email AS reviewer_email FROM external_deposits d JOIN accounts a ON a.id=d.owner
      LEFT JOIN accounts s ON s.id=d.sponsor LEFT JOIN accounts r ON r.id=d.reviewer`,
      "(?1='All' OR (?1='Pending')=(confirmed IS NULL)) AND (?2='' OR instr(lower(email),?2)>0 OR instr(lower(id),?2)>0 OR instr(lower(owner),?2)>0)",'confirmed IS NOT NULL,created DESC',[f,like]);
  }else if(view==='withdrawals'){
    const f=p('filter')||'Pending';
    data=await paged(`SELECT w.*,a.email,a.wallet,r.email AS reviewer_email,
        EXISTS(SELECT 1 FROM mining_withdrawals x WHERE x.address=w.address AND x.owner<>w.owner) AS flag_shared,
        (w.created-a.created_at<86400000) AS flag_new,NOT EXISTS(SELECT 1 FROM external_deposits WHERE owner=w.owner AND confirmed IS NOT NULL) AS flag_nodeposit,
        (SELECT COALESCE(SUM(amount_micro),0) FROM demo_ledger WHERE account_id=w.owner)<0 AS flag_negative
        FROM mining_withdrawals w JOIN accounts a ON a.id=w.owner LEFT JOIN accounts r ON r.id=w.reviewer`,
      "(?1='All' OR status=?1) AND (?2='' OR instr(lower(email),?2)>0 OR instr(lower(id),?2)>0 OR instr(lower(address),?2)>0 OR instr(lower(COALESCE(receipt,'')),?2)>0)",'status<>\'Pending\',created DESC',[f,like]);
  }else if(view==='contracts'){
    const g={Active:"state='Mining'",Restricted:"state IN ('Paused','On hold','Locked')",Ended:"state IN ('Expired','Retired')",All:'1'}[p('group')||'Active']||"state='Mining'";
    data=await paged(adminContractView,g+" AND (?2='' OR instr(lower(email),?2)>0 OR instr(lower(deposit),?2)>0)",'start DESC',[now,like]);
  }else if(view==='support'){
    const ticket=p('ticket');
    if(ticket)data={ticket:await one('SELECT t.*,a.email,a.wallet FROM support_tickets t JOIN accounts a ON a.id=t.owner WHERE t.id=?',ticket),
      thread:await all('SELECT m.*,a.email FROM support_messages m JOIN accounts a ON a.id=m.author WHERE m.ticket=? ORDER BY m.created,m.rowid',ticket)};
    else data=await paged(`SELECT t.*,a.email,a.wallet,(SELECT COUNT(*) FROM support_messages WHERE ticket=t.id AND kind='Message') AS messages,
        (SELECT body FROM support_messages WHERE ticket=t.id AND kind='Message' ORDER BY created DESC LIMIT 1) AS last_message FROM support_tickets t JOIN accounts a ON a.id=t.owner`,
      "(?1='All' OR status=?1) AND (?2='' OR instr(lower(subject),?2)>0 OR instr(lower(email),?2)>0)","status='Closed',updated DESC",[{['Needs reply']:'Open',Answered:'Answered',Closed:'Closed'}[p('filter')]||(p('filter')==='All'?'All':'Open'),like]);
  }else if(view==='team'){
    data={staff:await adminStaffList(env)};
  }else if(view==='audit'){
    const from=parseInt(p('from'))||0,to=parseInt(p('to'))||9e15;
    const where="(?1='All' OR area=?1) AND (?2='All' OR actor_email=?2) AND at>=?3 AND at<?4 AND (?5='' OR instr(lower(COALESCE(action,'')||' '||COALESCE(detail,'')||' '||COALESCE(account_email,'')||' '||COALESCE(target,'')||' '||COALESCE(actor_email,'')),?5)>0)";
    const params=[p('area')||'All',p('actor')||'All',from,to,like];
    if(p('format')==='csv'){
      const rows=await all('SELECT * FROM ('+adminAuditBase+') x WHERE '+where+' ORDER BY at DESC LIMIT 10000',...params);
      const cell=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
      const csv=[['Time (ISO)','Actor','Action','Area','Target','Account','DOGE','Details'].map(cell).join(','),...rows.map(x=>[new Date(x.at).toISOString(),x.actor_email,x.action,x.area,x.target,x.account_email||x.account,x.amount==null?'':(x.amount/1e6).toFixed(6),x.detail].map(cell).join(','))].join('\n');
      return new Response(csv,{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="dogemine-audit-'+new Date(now).toISOString().slice(0,10)+'.csv"','Cache-Control':'private, no-store'}});
    }
    data={...await paged(adminAuditBase,where,'at DESC',params),actors:(await all('SELECT DISTINCT actor_email FROM ('+adminAuditBase+') WHERE actor_email IS NOT NULL ORDER BY 1')).map(r=>r.actor_email)};
  }else if(view==='settings'){
    data={social:await socialSettings(env.DB),settings:await all('SELECT s.*,a.email FROM mining_settings s LEFT JOIN accounts a ON a.id=s.actor ORDER BY s.revision DESC LIMIT 200')};
  }else if(view==='system'){
    data={node:env.core?await env.core.status():null,
      email:{...(({provider,from,site,configured})=>({provider,from,site,configured}))(emailConfig(env)),
        pending:(await one('SELECT COUNT(*) AS n FROM notifications WHERE email_status IS NULL')).n,
        sent24:(await one('SELECT COUNT(*) AS n FROM email_log WHERE ok=1 AND at>?',now-86400000)).n,
        failed24:(await one('SELECT COUNT(*) AS n FROM email_log WHERE ok=0 AND at>?',now-86400000)).n,
        log:await all('SELECT kind,recipient,subject,ok,detail,at FROM email_log ORDER BY seq DESC LIMIT 15')},
      jobs:await all('SELECT * FROM job_runs ORDER BY seq DESC LIMIT 20'),
      backups:await all('SELECT b.*,a.email FROM backup_log b LEFT JOIN accounts a ON a.id=b.actor ORDER BY b.seq DESC LIMIT 10'),
      autoBackups:{configured:Boolean(env.BACKUPS),keepDays:backupKeepDays(env),runs:await all('SELECT * FROM backup_runs ORDER BY day DESC LIMIT 30'),stored:await listBackups(env)},
      errors:await all('SELECT * FROM error_log ORDER BY last_at DESC LIMIT 50'),
      errors24:(await one('SELECT COALESCE(SUM(count),0) AS n FROM error_log WHERE last_at>?',now-86400000)).n,
      security:{turnstile:Boolean(env.TURNSTILE_SECRET_KEY&&env.TURNSTILE_SITE_KEY),platformIdentity:String(env.DOGEMINE_TRUST_PLATFORM_IDENTITY||'').toLowerCase()==='true',
        jobSecret:Boolean(env.DOGEMINE_JOB_SECRET),deletions:(await one('SELECT COUNT(*) AS n FROM account_deletions')).n}
    };
  }else return adminReply({error:'Unknown view.'},404);
  return adminReply({...base,...data});
}

export async function supportApi(req,env,user,route,now){
  const db=env.DB,q=(sql,...args)=>db.prepare(sql).bind(...args);
  if(req.method==='POST'){
    const data=await req.json().catch(()=>({}));
    if(!adminUuid.test(String(data.id)))return adminReply({error:'Invalid request reference.'},400);
    const body=adminText(data.body,2000);
    if(!body)return adminReply({error:'Write a message of up to 2,000 characters.'},400);
    if(route==='/api/support/ticket'){
      const subject=adminText(data.subject,120),category=adminSupportCategories.includes(data.category)?data.category:'';
      if(!subject||!category)return adminReply({error:'Choose a topic and enter a subject of up to 120 characters.'},400);
      if(!await q('SELECT id FROM support_tickets WHERE id=?',data.id).first()&&(await q("SELECT COUNT(*) AS n FROM support_tickets WHERE owner=? AND status<>'Closed'",user.id).first()).n>=5)
        return adminReply({error:'You have 5 open tickets. Please wait for a reply before opening another.'},429);
      await db.batch([
        q('INSERT INTO support_tickets(id,owner,subject,category,status,created,updated) VALUES(?,?,?,?,\'Open\',?,?) ON CONFLICT(id) DO NOTHING',data.id,user.id,subject,category,now,now),
        q('INSERT INTO support_messages(id,ticket,author,staff,kind,body,created) SELECT ?,id,?,0,\'Message\',?,? FROM support_tickets WHERE id=? AND owner=? ON CONFLICT(id) DO NOTHING',data.id,user.id,body,now,data.id,user.id)
      ]);
    }else if(route==='/api/support/reply'){
      const ticket=await q('SELECT id FROM support_tickets WHERE id=? AND owner=?',String(data.ticket||''),user.id).first();
      if(!ticket)return adminReply({error:'Unknown ticket.'},404);
      await db.batch([
        q("INSERT INTO support_messages(id,ticket,author,staff,kind,body,created) VALUES(?,?,?,0,'Message',?,?) ON CONFLICT(id) DO NOTHING",data.id,ticket.id,user.id,body,now),
        q("UPDATE support_tickets SET status='Open',updated=? WHERE id=? AND EXISTS(SELECT 1 FROM support_messages WHERE id=? AND created=?)",now,ticket.id,data.id,now)
      ]);
    }else return adminReply({error:'Unknown operation.'},404);
  }else if(route!=='/api/support')return adminReply({error:'Unknown operation.'},404);
  const tickets=(await q('SELECT id,subject,category,status,created,updated FROM support_tickets WHERE owner=? ORDER BY status=\'Closed\',updated DESC LIMIT 50',user.id).all()).results;
  const messages=(await q(`SELECT m.id,m.ticket,m.staff,m.kind,m.body,m.created FROM support_messages m JOIN support_tickets t ON t.id=m.ticket
    WHERE t.owner=? ORDER BY m.created,m.rowid`,user.id).all()).results;
  return adminReply({categories:adminSupportCategories,tickets:tickets.map(t=>({...t,messages:messages.filter(m=>m.ticket===t.id)}))});
}

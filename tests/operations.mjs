import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {accountApi} from '../worker/accounts.mjs';
import {runJobs} from '../worker/jobs.mjs';

// End-to-end through the real request handler (cookies, origin checks, routing).
function setup(extra={}){
  const sql=new DatabaseSync(':memory:');
  for(const {tag} of JSON.parse(readFileSync('drizzle/meta/_journal.json','utf8')).entries)sql.exec(readFileSync('drizzle/'+tag+'.sql','utf8'));
  const DB={prepare(q){return {bind(...args){const s=sql.prepare(q);return {run:()=>{const r=s.run(...args);return {meta:{changes:Number(r.changes)}}},first:()=>s.get(...args),all:()=>({results:s.all(...args)})}}}},batch(ops){sql.exec('BEGIN');try{for(const op of ops)op.run();sql.exec('COMMIT')}catch(e){sql.exec('ROLLBACK');throw e}}};
  const env={DB,SUPABASE_URL:'https://provider.example',SUPABASE_PUBLISHABLE_KEY:'test',DOGEMINE_OWNER_EMAIL:'owner@example.test',...extra};
  const provider=async(url,opts)=>{const {email,token}=JSON.parse(opts.body);
    if(url.pathname.endsWith('/otp'))return Response.json({});
    return token==='123456'?Response.json({access_token:'mock',expires_in:3600,user:{email,id:'uid-'+email}}):Response.json({},{status:400})};
  const api=(path,body,cookie='',headers={})=>accountApi(new Request('https://site.test/api/'+path,{method:body?'POST':'GET',headers:{Origin:'https://site.test',Cookie:cookie,...headers},body:body&&JSON.stringify(body)}),env,provider);
  const json=async(...args)=>(await api(...args)).json();
  const login=async email=>{await api('auth/otp',{email});const r=await api('auth/verify',{email,token:'123456'});assert.equal(r.status,200,email);return r.headers.get('Set-Cookie').split(';')[0]};
  return {sql,env,api,json,login};
}
const uuid=()=>crypto.randomUUID();
const addr='DDogepartyxxxxxxxxxxxxxxxxxxw1dfzr';

test('platform identity headers are ignored unless explicitly trusted',async()=>{
  const headers={'oai-authenticated-user-id':'x1','oai-authenticated-user-email':'owner@example.test'};
  assert.equal((await setup().api('admin',null,'',headers)).status,401,'spoofed owner headers do nothing by default');
  const trusted=setup({DOGEMINE_TRUST_PLATFORM_IDENTITY:'true'});
  assert.equal((await trusted.api('admin',null,'',headers)).status,200);
});

test('sessions last 30 days, slide forward, and can be revoked individually or everywhere',async()=>{
  const {api,json,login,sql}=setup();
  const first=await login('a@example.test'),second=await login('a@example.test');
  const verify=await (async()=>{await api('auth/otp',{email:'c@example.test'});return api('auth/verify',{email:'c@example.test',token:'123456'})})();
  assert.match(verify.headers.get('Set-Cookie'),/Max-Age=2592000/);
  let list=(await json('auth/sessions',null,first)).sessions;
  assert.equal(list.length,2);assert.equal(list.filter(s=>s.current).length,1);
  // An hour after last use, the next request extends the session and refreshes the cookie
  sql.exec("UPDATE sessions SET seen=seen-7200000,expires_at=expires_at-7200000");
  const res=await api('mining',null,first);assert.match(res.headers.get('Set-Cookie')||'',/Max-Age=2592000/);
  assert.equal((await api('mining',null,first)).headers.get('Set-Cookie'),null,'no refresh on every request');
  // Revoke the other session, then sign out everywhere
  const other=list.find(s=>!s.current&&s.id);
  const mine=(await json('auth/sessions',null,first)).sessions.find(s=>s.current);
  assert.equal((await api('auth/revoke',{session:mine.id},first)).status,400,'cannot revoke the current session this way');
  list=(await json('auth/revoke',{session:other.id},first)).sessions;assert.equal(list.length,1);
  assert.equal((await api('mining',null,second)).status,401);
  await login('a@example.test');
  assert.equal((await api('auth/logout-all',{},first)).status,200);
  assert.equal((await api('mining',null,first)).status,401);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM sessions WHERE account_id='uid-a@example.test'").get().n,0);
});

test('sign-in codes, deposits and withdrawals are rate limited by owner settings',async()=>{
  const {api,json,login}=setup();
  for(let i=0;i<5;i++)assert.equal((await api('auth/otp',{email:'spam@example.test'})).status,200);
  const limited=await api('auth/otp',{email:'spam@example.test'});assert.equal(limited.status,429);assert.match((await limited.json()).error,/Try again in \d+ min/);
  for(let i=0;i<5;i++)await api('auth/otp',{email:'x'+i+'@example.test'},'',{'CF-Connecting-IP':'203.0.113.9'});
  for(let i=0;i<15;i++)await api('auth/otp',{email:'y'+i+'@example.test'},'',{'CF-Connecting-IP':'203.0.113.9'});
  assert.equal((await api('auth/otp',{email:'z@example.test'},'',{'CF-Connecting-IP':'203.0.113.9'})).status,429,'per-network-address limit');

  const a=await login('a@example.test'),owner=await login('owner@example.test');
  const ids=[uuid(),uuid(),uuid()];
  for(const id of ids)assert.equal((await api('mining/deposit',{id,amount:'10'},a)).status,200);
  assert.equal((await api('mining/deposit',{id:uuid(),amount:'10'},a)).status,429,'three pending deposits at most');
  assert.equal((await api('mining/deposit',{id:ids[0],amount:'10'},a)).status,200,'retrying a request is still fine');
  await api('admin/adjust',{id:uuid(),account:'uid-a@example.test',amount:'50',reason:'test funds'},owner);
  assert.equal((await api('mining/withdraw',{id:uuid(),amount:'0.05',address:addr},a)).status,400,'minimum 0.1 DOGE');
  const terms=(await json('mining',null,owner)).terms;
  const settings={id:uuid(),revision:terms.revision,mode:'fixed',minutes:20,price:1000000,days:365,daily:2850,commission:500,credit:60,otp_hour:5,pending_deposits:3,min_withdraw:100000,daily_withdraw:20000000,session_days:30};
  assert.equal((await api('mining/settings',{...settings,daily_withdraw:50000,min_withdraw:100000},owner)).status,400,'minimum above daily cap is refused');
  assert.equal((await api('mining/settings',settings,owner)).status,200);
  assert.equal((await api('mining/withdraw',{id:uuid(),amount:'15',address:addr},a)).status,200);
  const over=await api('mining/withdraw',{id:uuid(),amount:'6',address:addr},a);
  assert.equal(over.status,429);assert.match((await over.json()).error,/Available in the next 24 hours: 5\.000000/);
});

test('staff roles limit what Support and Viewer can do',async()=>{
  const {api,json,login}=setup();
  const owner=await login('owner@example.test'),a=await login('a@example.test'),sup=await login('help@example.test'),view=await login('look@example.test');
  assert.equal((await api('admin',null,sup)).status,403,'not staff yet');
  await api('admin/staff',{id:uuid(),email:'Help@Example.test',role:'Support'},owner);
  await api('admin/staff',{id:uuid(),email:'look@example.test',role:'Viewer'},owner);
  assert.equal((await api('admin/staff',{id:uuid(),email:'owner@example.test',role:'Viewer'},owner)).status,400);
  assert.equal((await api('admin/staff',{id:uuid(),email:'x@example.test',role:'Owner'},sup)).status,403);
  const dep={id:uuid(),amount:'10'};await api('mining/deposit',dep,a);
  const t={id:uuid(),subject:'Help',category:'Deposit',body:'Where is it?'};await api('support/ticket',t,a);
  // Support: reply to tickets and write notes, but no money or settings
  const supView=await json('mining',null,sup);assert.equal(supView.role,'Support');assert.equal(supView.admin,true);assert.equal(supView.queue.length,1);
  assert.equal((await api('admin/support',{id:uuid(),ticket:t.id,action:'Reply',body:'On it'},sup)).status,200);
  assert.equal((await api('admin/note',{id:uuid(),account:'uid-a@example.test',body:'Asked about deposit'},sup)).status,200);
  assert.equal((await api('mining/review',{id:dep.id,action:'Confirm'},sup)).status,403);
  assert.equal((await api('admin/adjust',{id:uuid(),account:'uid-a@example.test',amount:'5',reason:'x'},sup)).status,403);
  assert.equal((await api('admin/status',{id:uuid(),account:'uid-a@example.test',status:'Frozen',reason:'x'},sup)).status,403);
  assert.equal((await api('admin/backup',null,sup)).status,403);
  // Viewer: read only
  const v=await json('admin',null,view);assert.equal(v.role,'Viewer');assert.deepEqual(v.permissions,['view']);
  assert.equal((await api('admin/support',{id:uuid(),ticket:t.id,action:'Close'},view)).status,403);
  assert.equal((await api('admin/note',{id:uuid(),account:'uid-a@example.test',body:'x'},view)).status,403);
  // Removing a role takes effect immediately; the audit log names who did what
  await api('admin/staff',{id:uuid(),email:'help@example.test',role:'Removed'},owner);
  assert.equal((await api('admin',null,sup)).status,403);
  const o={...await json('admin?view=team',null,owner),audit:(await json('admin?view=audit',null,owner)).rows};
  assert.deepEqual(o.staff.map(s=>s.email+':'+s.role),['owner@example.test:Owner','look@example.test:Viewer']);
  assert.ok(o.audit.some(x=>x.action==='Support reply'&&x.actor_email==='help@example.test'));
  assert.ok(o.audit.some(x=>x.action==='Staff removed'&&x.detail==='help@example.test'));
});

test('frozen accounts cannot move money; users are told why; notes stay private',async()=>{
  const {api,json,login}=setup();
  const owner=await login('owner@example.test'),a=await login('a@example.test');
  await api('admin/adjust',{id:uuid(),account:'uid-a@example.test',amount:'5',reason:'test funds'},owner);
  const freeze={id:uuid(),account:'uid-a@example.test',status:'Frozen',reason:'Verifying recent activity'};
  assert.equal((await api('admin/status',{...freeze,reason:''},owner)).status,400);
  assert.equal((await api('admin/status',freeze,owner)).status,200);
  assert.equal((await api('admin/status',{...freeze,id:uuid()},owner)).status,409,'already frozen');
  const blocked=await api('mining/deposit',{id:uuid(),amount:'1'},a);assert.equal(blocked.status,423);assert.match((await blocked.json()).error,/Verifying recent activity/);
  assert.equal((await api('mining/withdraw',{id:uuid(),amount:'1',address:addr},a)).status,423);
  const me=await json('mining',null,a);assert.equal(me.account.status,'Frozen');assert.equal(me.account.reason,'Verifying recent activity');
  assert.ok(me.notifications.some(n=>n.title==='Account frozen'));
  await api('admin/note',{id:uuid(),account:'uid-a@example.test',body:'Private: checked IDs'},owner);
  assert.ok(!JSON.stringify(await json('mining',null,a)).includes('checked IDs'),'notes never reach the user');
  const detail=await json('admin?view=account&id=uid-a%40example.test',null,owner);
  assert.equal(detail.notes.length,1);assert.equal(detail.statusHistory.length,1);
  assert.equal(detail.account.status,'Frozen');assert.equal((await json('admin?view=accounts&status=Frozen',null,owner)).total,1);
  await api('admin/status',{id:uuid(),account:'uid-a@example.test',status:'Active',reason:'Verified'},owner);
  assert.equal((await api('mining/withdraw',{id:uuid(),amount:'1',address:addr},a)).status,200);
  const audit=(await json('admin?view=audit',null,owner)).rows.map(x=>x.action);
  for(const action of ['Account frozen','Account unfrozen','Note added'])assert.ok(audit.includes(action),action);
});

test('notifications cover the main events and can be marked read',async()=>{
  const {api,json,login}=setup();
  const owner=await login('owner@example.test'),a=await login('a@example.test'),b=await login('b@example.test');
  const dep={id:uuid(),amount:'100'};await api('mining/deposit',dep,a);await api('mining/review',{id:dep.id,action:'Confirm'},owner);
  const ref={id:uuid(),amount:'10',sponsor:'uid-a@example.test'};await api('mining/deposit',ref,b);await api('mining/review',{id:ref.id,action:'Confirm'},owner);
  const contract=(await json('mining',null,a)).contracts[0];
  await api('mining/contract',{id:uuid(),contract:contract.deposit,version:0,action:'Pause',reason:'Maintenance'},owner);
  const w={id:uuid(),amount:'0.2',address:addr};await api('mining/withdraw',w,a);await api('mining/review',{id:w.id,action:'Paid',receipt:'R-1'},owner);
  const t={id:uuid(),subject:'Q',category:'Other',body:'?'};await api('support/ticket',t,a);await api('admin/support',{id:uuid(),ticket:t.id,action:'Reply',body:'A'},owner);
  let me=await json('mining',null,a);
  assert.deepEqual(me.notifications.map(n=>n.title).sort(),['Contract paused','Deposit confirmed','Referral commission earned','Support replied','Withdrawal paid']);
  assert.equal(me.unread,5);
  assert.equal((await json('notifications/read',{id:me.notifications[0].id},a)).unread,4);
  assert.equal((await json('notifications/read',{id:me.notifications[1].id},b)).unread,1,'b still has its own unread notification');
  assert.equal((await json('mining',null,a)).unread,4,'users cannot touch others’ notifications');
  assert.equal((await json('notifications/read',{all:true},a)).unread,0);
  assert.equal((await json('mining',null,b)).notifications.length,1);
});

test('background jobs credit rewards for idle accounts, clean up and send one daily summary',async()=>{
  const {api,json,login,sql,env}=setup({DOGEMINE_JOB_SECRET:'s3cret'});
  const owner=await login('owner@example.test'),a=await login('a@example.test');
  const dep={id:uuid(),amount:'1000'};await api('mining/deposit',dep,a);await api('mining/review',{id:dep.id,action:'Confirm'},owner);
  sql.exec("UPDATE mining_contracts SET start=start-3*3600000,end=end-3*3600000");// pretend it started three hours ago
  sql.exec("INSERT INTO sessions VALUES('dead','uid-a@example.test',1,0,0,NULL)");
  const r=await runJobs(env,'schedule');
  assert.equal(r.ok,true);assert.equal(r.rewards,1);assert.ok(r.sessionsRemoved>=1);assert.equal(r.summaries,1);
  assert.equal((await runJobs(env,'schedule')).summaries,0,'one summary per day');
  const ownerView=await json('mining',null,owner);assert.ok(ownerView.notifications.some(n=>n.kind==='Summary'&&/0 deposits to confirm/.test(n.body)));
  assert.equal((await api('jobs/run',{},'',{Authorization:'Bearer wrong'})).status,404);
  assert.equal((await api('jobs/run',{},'',{Authorization:'Bearer s3cret'})).status,200);
  assert.equal((await api('admin/jobs',{id:uuid()},a)).status,403);
  assert.equal((await api('admin/jobs',{id:uuid()},owner)).status,200);
  const jobs=(await json('admin?view=system',null,owner)).jobs;assert.deepEqual(jobs.slice(0,4).map(j=>j.source),['manual','endpoint','schedule','schedule']);assert.ok(jobs.every(j=>j.ok===1));
});

test('owner backups include the ledger but never sessions, and are logged',async()=>{
  const {api,json,login}=setup();
  const owner=await login('owner@example.test'),a=await login('a@example.test');
  await api('admin/adjust',{id:uuid(),account:'uid-a@example.test',amount:'3',reason:'test'},owner);
  assert.equal((await api('admin/backup',null,a)).status,403);
  const res=await api('admin/backup',null,owner);
  assert.match(res.headers.get('Content-Disposition'),/attachment; filename="dogemine-backup-/);
  const backup=await res.json();
  assert.equal(backup.format,'dogemine-backup');assert.equal(backup.schema,'0013_account_addresses');
  assert.equal(backup.tables.demo_ledger.length,1);assert.equal(backup.tables.accounts.length,2);
  assert.ok(!('sessions' in backup.tables)&&!('auth_requests' in backup.tables));
  assert.ok((await json('admin?view=audit',null,owner)).rows.some(x=>x.action==='Backup downloaded'));
});

test('wallet sign-in can be switched off by the owner and is reported publicly',async()=>{
  const {api,json,login}=setup();
  let pub=await json('public');assert.equal(pub.walletLogin,true);assert.equal(pub.terms.price,1000000);assert.ok(!('otp_hour' in pub.terms),'only the terms a wallet account needs');
  const owner=await login('owner@example.test'),a=await login('a@example.test');
  const terms=(await json('mining',null,owner)).terms;
  const base={revision:terms.revision,mode:'fixed',minutes:20,price:1000000,days:365,daily:2850,commission:500,credit:60};
  assert.equal((await api('mining/settings',{...base,id:uuid(),wallet_login:0},a)).status,403);
  assert.equal((await api('mining/settings',{...base,id:uuid(),wallet_login:2},owner)).status,400);
  assert.equal((await api('mining/settings',{...base,id:uuid(),wallet_login:0},owner)).status,200);
  pub=await json('public');assert.equal(pub.walletLogin,false);
  assert.ok((await json('admin?view=audit',null,owner)).rows.some(x=>/wallet sign-in off/.test(x.detail||'')));
  assert.equal((await api('public',{})).status,405);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {appFetch} from '../worker/app.mjs';
import {runJobs} from '../worker/jobs.mjs';
import {logError} from '../worker/errors.mjs';

// Bot check, security headers, error log, personal data, owner console paging and backups,
// all through the real request handler.
function setup(extra={}){
  const sql=new DatabaseSync(':memory:');
  for(const {tag} of JSON.parse(readFileSync('drizzle/meta/_journal.json','utf8')).entries)sql.exec(readFileSync('drizzle/'+tag+'.sql','utf8'));
  const DB={prepare(q){return {bind(...args){const s=sql.prepare(q);return {run:()=>{const r=s.run(...args);return {meta:{changes:Number(r.changes)}}},first:()=>s.get(...args),all:()=>({results:s.all(...args)})}}}},batch(ops){sql.exec('BEGIN');try{for(const op of ops)op.run();sql.exec('COMMIT')}catch(e){sql.exec('ROLLBACK');throw e}}};
  const env={DB,SUPABASE_URL:'https://provider.example',SUPABASE_PUBLISHABLE_KEY:'test',DOGEMINE_OWNER_EMAIL:'owner@example.test',...extra};
  const provider=async(url,opts)=>{const {email,token}=JSON.parse(opts.body);
    if(url.pathname.endsWith('/otp'))return Response.json({});
    return token==='123456'?Response.json({access_token:'mock',expires_in:3600,user:{email,id:'uid-'+email}}):Response.json({},{status:400})};
  const asset=async p=>p==='/index.html'||p==='/'?{type:'text/html',body:'<!doctype html>',cache:'no-cache'}:null;
  const raw=(path,{body,cookie='',headers={},method,origin='https://site.test'}={})=>appFetch(new Request('https://site.test'+path,{method:method||(body?'POST':'GET'),
    headers:{...(origin?{Origin:origin}:{}),Cookie:cookie,'CF-Connecting-IP':'203.0.113.9',...headers},body:body&&JSON.stringify(body)}),env,{asset,send:provider});
  const api=(path,body,cookie)=>raw('/api/'+path,{body,cookie});
  const json=async(...a)=>(await api(...a)).json();
  const login=async email=>{await api('auth/otp',{email,turnstile:'ok'});const r=await api('auth/verify',{email,token:'123456'});assert.equal(r.status,200,email);return r.headers.get('Set-Cookie').split(';')[0]};
  return {sql,env,raw,api,json,login};
}
const uuid=()=>crypto.randomUUID();
// Stand-in for Cloudflare's Turnstile verification endpoint.
function mockTurnstile(t,fn){
  const real=globalThis.fetch,calls=[];
  globalThis.fetch=async(url,opts)=>{
    if(String(url).startsWith('https://challenges.cloudflare.com/')){const f=opts.body;calls.push({secret:f.get('secret'),response:f.get('response'),ip:f.get('remoteip')});return fn(f)}
    return real(url,opts);
  };
  t.after(()=>{globalThis.fetch=real});
  return calls;
}
const keys={TURNSTILE_SITE_KEY:'1x00000000000000000000AA',TURNSTILE_SECRET_KEY:'1x0000000000000000000000000000000AA'};

test('the bot check is off by default and, when set up, guards new sign-ins and fails closed',async t=>{
  const plain=setup();
  assert.equal((await plain.json('public')).turnstileSiteKey,null);
  assert.equal((await plain.api('auth/otp',{email:'a@example.test'})).status,200,'no keys: no check');

  const {api,json,sql}=setup(keys);
  let pass=true;const calls=mockTurnstile(t,f=>pass?Response.json({success:true}):Response.json({success:false,'error-codes':['invalid-input-response']}));
  assert.equal((await json('public')).turnstileSiteKey,keys.TURNSTILE_SITE_KEY);
  const ok=await api('auth/otp',{email:'a@example.test',turnstile:'token-1'});
  assert.equal(ok.status,200);
  assert.deepEqual(calls[0],{secret:keys.TURNSTILE_SECRET_KEY,response:'token-1',ip:'203.0.113.9'});
  pass=false;
  const bad=await api('auth/otp',{email:'b@example.test',turnstile:'forged'});
  assert.equal(bad.status,400);assert.equal((await bad.json()).botCheck,true);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM auth_requests WHERE email='b@example.test'").get().n,0,'a failed check does not use up the rate limit');
  assert.equal((await api('auth/otp',{email:'c@example.test'})).status,400,'a missing token fails');
  assert.equal(calls.length,2,'a missing token is refused without asking Cloudflare');
  // Entering the code (second step) is not challenged again
  assert.equal((await api('auth/verify',{email:'a@example.test',token:'123456'})).status,200);
  // Wallet sign-in: the first step is checked too
  assert.equal((await api('auth/wallet',{address:'DDogepartyxxxxxxxxxxxxxxxxxxw1dfzr',turnstile:'forged'})).status,400);
  // If Cloudflare cannot be reached, sign-in is refused rather than let through
  globalThis.fetch=async()=>{throw new TypeError('network down')};
  assert.equal((await api('auth/otp',{email:'d@example.test',turnstile:'token-2'})).status,400);
});

test('every response carries security headers; HSTS only over https',async()=>{
  const {raw}=setup();
  for(const path of ['/','/api/public','/no-such-page']){
    const r=await raw(path);
    const csp=r.headers.get('Content-Security-Policy');
    assert.match(csp,/default-src 'self'/);assert.match(csp,/frame-ancestors 'none'/);assert.match(csp,/script-src 'self' https:\/\/challenges\.cloudflare\.com/);
    assert.equal(r.headers.get('X-Content-Type-Options'),'nosniff');
    assert.equal(r.headers.get('X-Frame-Options'),'DENY');
    assert.equal(r.headers.get('Referrer-Policy'),'strict-origin-when-cross-origin');
    assert.match(r.headers.get('Strict-Transport-Security'),/max-age=31536000/);
  }
  const local=await appFetch(new Request('http://localhost:8787/api/public'),setup().env,{asset:async()=>null});
  assert.equal(local.headers.get('Strict-Transport-Security'),null);
  assert.equal((await raw('/account')).status,301);
});

test('server and browser errors are logged once per hour with a count, and users see a generic message',async()=>{
  const {raw,sql,env}=setup();
  const prepare=env.DB.prepare;
  env.DB.prepare=q=>{if(q.includes('FROM mining_settings'))throw Error('database is locked');return prepare(q)};
  for(let i=0;i<3;i++){
    const r=await raw('/api/public');
    assert.equal(r.status,500);assert.deepEqual(await r.json(),{error:'Something went wrong. Please try again.'});
  }
  let rows=sql.prepare('SELECT * FROM error_log').all();
  assert.equal(rows.length,1);assert.equal(rows[0].source,'server');assert.equal(rows[0].count,3);assert.equal(rows[0].route,'GET /api/public');
  env.DB.prepare=prepare;assert.equal(rows[0].message,'database is locked');
  // Browser reports: same-origin POST only
  assert.equal((await raw('/api/errors',{body:{message:'x'},origin:'https://evil.test'})).status,403);
  assert.equal((await raw('/api/errors',{body:{message:'x'},origin:null})).status,403);
  assert.equal((await raw('/api/errors',{body:{message:'boom is not defined',source:'/mining-account.js:1:2',stack:'ReferenceError…',page:'https://site.test/mining-account?x=1#admin'}})).status,200);
  const b=sql.prepare("SELECT * FROM error_log WHERE source='browser'").get();
  assert.equal(b.route,'/mining-account');assert.match(b.detail,/mining-account\.js/);
  // A different message is a new row; an old one stops being merged after an hour
  await logError(env,'job','background jobs','other');sql.exec("UPDATE error_log SET last_at=last_at-7200000 WHERE source='job'");
  await logError(env,'job','background jobs','other');
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM error_log WHERE source='job'").get().n,2);
});

test('the owner console lists errors in System and jobs clear old ones',async()=>{
  const {sql,env,login,json}=setup();
  const owner=await login('owner@example.test');
  await logError(env,'server','GET /api/x','recent');await logError(env,'server','GET /api/y','ancient');
  sql.exec("UPDATE error_log SET last_at=last_at-31*86400000 WHERE message='ancient'");
  let sys=await json('admin?view=system',null,owner);
  assert.equal(sys.errors.length,2);assert.equal(sys.errors24,1);
  assert.equal((await json('admin',null,owner)).errors24,1,'the overview raises recent errors');
  await runJobs(env,'manual');
  sys=await json('admin?view=system',null,owner);
  assert.deepEqual(sys.errors.map(e=>e.message),['recent']);
});

test('users can export their data; staff notes stay private',async()=>{
  const {api,json,login}=setup();
  const a=await login('a@example.test'),owner=await login('owner@example.test');
  await api('mining/deposit',{id:uuid(),amount:'10'},a);
  await api('support/ticket',{id:uuid(),subject:'Hello',category:'Other',body:'Question'},a);
  await api('admin/note',{id:uuid(),account:'uid-a@example.test',body:'Secret staff note'},owner);
  assert.equal((await api('account/export')).status,401);
  const res=await api('account/export',null,a);
  assert.equal(res.status,200);assert.match(res.headers.get('Content-Disposition'),/attachment; filename="dogemine-my-data-\d{4}-\d{2}-\d{2}\.json"/);
  const text=await res.text(),data=JSON.parse(text);
  assert.equal(data.format,'dogemine-personal-data');assert.equal(data.account.email,'a@example.test');
  assert.equal(data.deposits.length,1);assert.equal(data.supportTickets[0].messages[0].author,'You');
  assert.equal(data.signedInDevices.length,1);
  assert.ok(!text.includes('Secret staff note'),'staff notes are not part of the export');
  assert.ok(!text.includes('token')&&!text.includes('"id":"'+'sess'),'no session secrets');
});

test('users can delete their account; referrers keep their earnings; staff cannot delete themselves',async()=>{
  const {api,json,login,sql}=setup();
  const sponsor=await login('s@example.test'),a=await login('a@example.test'),owner=await login('owner@example.test');
  const dep={id:uuid(),amount:'100',sponsor:'uid-s@example.test'};
  assert.equal((await api('mining/deposit',dep,a)).status,200);
  assert.equal((await api('mining/review',{id:dep.id,action:'Confirm'},owner)).status,200);
  await api('support/ticket',{id:uuid(),subject:'Q',category:'Other',body:'?'},a);
  const sponsorBalance=(await json('mining',null,sponsor)).balance;
  assert.ok(sponsorBalance>0,'sponsor earned a commission');

  assert.equal((await api('account/delete',{confirm:'yes'},a)).status,400,'must type DELETE');
  const del=await api('account/delete',{confirm:'DELETE'},a);
  assert.equal(del.status,200);assert.match(del.headers.get('Set-Cookie'),/Max-Age=0/);
  assert.equal((await api('account',null,a)).status,401,'signed out everywhere');
  for(const [table,col] of [['accounts','id'],['demo_ledger','account_id'],['mining_deposits','owner'],['mining_contracts','owner'],['support_tickets','owner'],['sessions','account_id'],['mining_referrals','owner']])
    assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM '+table+' WHERE '+col+'=?').get('uid-a@example.test').n,0,table);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM auth_requests WHERE email='a@example.test'").get().n,0);
  assert.equal((await json('mining',null,sponsor)).balance,sponsorBalance,'the referrer keeps the commission');
  const audit=(await json('admin?view=audit',null,owner)).rows;
  assert.ok(audit.some(x=>x.action==='Account deleted by user'&&/Email account/.test(x.detail)));
  // Signing in again starts a brand-new, empty account
  const again=await login('a@example.test');assert.equal((await json('mining',null,again)).balance,0);
  // Staff and the owner are refused
  assert.equal((await api('account/delete',{confirm:'DELETE'},owner)).status,403);
  await api('admin/staff',{id:uuid(),email:'s@example.test',role:'Support'},owner);
  assert.equal((await api('account/delete',{confirm:'DELETE'},sponsor)).status,403);
});

test('owner console lists are paged and searched on the server',async()=>{
  const {sql,json,login}=setup();
  const owner=await login('owner@example.test');
  const ins=sql.prepare('INSERT INTO accounts(id,email,created_at) VALUES(?,?,?)');
  for(let i=0;i<60;i++)ins.run('bulk-'+i,'user'+String(i).padStart(2,'0')+'@bulk.test',1000+i);
  let page=await json('admin?view=accounts',null,owner);
  assert.equal(page.total,61);assert.equal(page.rows.length,25);assert.equal(page.pageSize,25);
  page=await json('admin?view=accounts&page=2',null,owner);
  assert.equal(page.rows.length,11);assert.equal(page.page,2);
  const found=await json('admin?view=accounts&q=USER07',null,owner);
  assert.equal(found.total,1);assert.equal(found.rows[0].email,'user07@bulk.test');
  assert.equal((await json('admin?view=accounts&q=%25',null,owner)).total,0,'% is searched as text, not a wildcard');
  assert.equal((await json('admin?view=deposits',null,owner)).total,0);
  assert.equal((await json('admin?view=nope',null,owner)).error,'Unknown view.');
  const o=await json('admin',null,owner);
  assert.equal(o.view,'overview');assert.equal(o.kpis.accounts,61);assert.equal(o.days,14);assert.equal(o.counts.deposits,0);
  assert.ok(!('accounts' in o)&&!('rows' in o),'the overview carries totals, not every record');
});

test('the audit log filters on the server and exports CSV',async()=>{
  const {api,json,login}=setup();
  const owner=await login('owner@example.test');await login('a@example.test');
  for(let i=0;i<30;i++)await api('admin/adjust',{id:uuid(),account:'uid-a@example.test',amount:'1',reason:'credit '+i},owner);
  await api('admin/note',{id:uuid(),account:'uid-a@example.test',body:'checked'},owner);
  const all=await json('admin?view=audit',null,owner);
  assert.equal(all.total,31);assert.equal(all.rows.length,25);assert.deepEqual(all.actors,['owner@example.test']);
  assert.equal((await json('admin?view=audit&q=credit%2029',null,owner)).total,1);
  assert.equal((await json('admin?view=audit&area=Settings',null,owner)).total,0);
  const csv=await api('admin?view=audit&q=credit&format=csv',null,owner);
  assert.equal(csv.headers.get('Content-Type'),'text/csv; charset=utf-8');
  const lines=(await csv.text()).split('\n');assert.equal(lines.length,31);assert.match(lines[0],/^"Time \(ISO\)","Actor"/);
});

test('daily backups are stored once a day, old copies are pruned, and owners can download them',async()=>{
  const store=new Map();
  const BACKUPS={async put(k,v){store.set(k,{body:v,uploaded:new Date()})},async get(k){const o=store.get(k);return o&&{text:async()=>o.body}},
    async list({prefix}){return {objects:[...store.keys()].filter(k=>k.startsWith(prefix)).map(key=>({key,size:store.get(key).body.length,uploaded:store.get(key).uploaded}))}},async delete(k){store.delete(k)}};
  const {env,api,json,login,sql}=setup({BACKUPS,DOGEMINE_BACKUP_DAYS:'7'});
  const owner=await login('owner@example.test'),a=await login('a@example.test');
  store.set('dogemine-backup-2000-01-01.json',{body:'{}',uploaded:new Date(0)});
  const now=Date.now(),today=new Date(now).toISOString().slice(0,10);
  await runJobs(env,'schedule',now);await runJobs(env,'schedule',now+60000);
  assert.deepEqual([...store.keys()],['dogemine-backup-'+today+'.json'],'one copy for today; the old one is pruned');
  const run=sql.prepare('SELECT * FROM backup_runs').all();
  assert.equal(run.length,1);assert.equal(run[0].ok,1);assert.ok(run[0].rows>0);
  const copy=JSON.parse(store.get('dogemine-backup-'+today+'.json').body);
  assert.equal(copy.schema,'0017_balance_purchases');assert.equal(copy.createdBy,'automatic');assert.ok(!('sessions' in copy.tables));
  const sys=await json('admin?view=system',null,owner);
  assert.equal(sys.autoBackups.configured,true);assert.equal(sys.autoBackups.keepDays,7);assert.equal(sys.autoBackups.stored.length,1);
  const dl=await api('admin/backup?key=dogemine-backup-'+today+'.json',null,owner);
  assert.equal(dl.status,200);assert.equal(JSON.parse(await dl.text()).format,'dogemine-backup');
  assert.equal((await api('admin/backup?key=../../etc/passwd',null,owner)).status,404);
  assert.equal((await api('admin/backup?key=dogemine-backup-'+today+'.json',null,a)).status,403);
  assert.ok((await json('admin?view=audit',null,owner)).rows.some(x=>x.action==='Stored backup downloaded'));
  // A failed upload is recorded, logged, and retried by the next run
  const put=BACKUPS.put;BACKUPS.put=async()=>{throw Error('bucket unavailable')};store.clear();sql.exec('DELETE FROM backup_runs');
  await runJobs(env,'schedule',now);
  assert.equal(sql.prepare('SELECT ok FROM backup_runs').get().ok,0);
  assert.equal(sql.prepare("SELECT message FROM error_log WHERE route='daily backup'").get().message,'bucket unavailable');
  BACKUPS.put=put;await runJobs(env,'schedule',now);
  assert.equal(sql.prepare('SELECT ok FROM backup_runs').get().ok,1);assert.equal(store.size,1);
});

test('without backup storage nothing breaks and the console says it is off',async()=>{
  const {env,json,login}=setup();
  const owner=await login('owner@example.test');
  assert.equal((await runJobs(env,'schedule')).ok,true);
  const sys=await json('admin?view=system',null,owner);
  assert.equal(sys.autoBackups.configured,false);assert.deepEqual(sys.autoBackups.stored,[]);
});

test('the owner can pause demo deposit requests; waiting requests can still be confirmed',async()=>{
  const {api,json,login,sql}=setup();
  const owner=await login('owner@example.test'),a=await login('a@example.test');
  const waiting=uuid();
  assert.equal((await api('mining/deposit',{id:waiting,amount:'10'},a)).status,200);
  assert.equal((await json('mining',null,a)).terms.deposits_open,1,'on by default');
  const t=(await json('mining',null,owner)).terms;
  const base={revision:t.revision,mode:'fixed',minutes:20,price:1000000,days:365,daily:2850,commission:500,credit:60};
  assert.equal((await api('mining/settings',{...base,id:uuid(),deposits_open:2},owner)).status,400);
  assert.equal((await api('mining/settings',{...base,id:uuid(),deposits_open:0},a)).status,403,'owner only');
  assert.equal((await api('mining/settings',{...base,id:uuid(),deposits_open:0},owner)).status,200);
  assert.equal((await json('mining',null,a)).terms.deposits_open,0,'the dashboard learns deposits are paused');
  const paused=await api('mining/deposit',{id:uuid(),amount:'10'},a);
  assert.equal(paused.status,403);assert.match((await paused.json()).error,/paused/);
  assert.equal((await api('mining/deposit',{id:waiting,amount:'10'},a)).status,200,'retrying an earlier request is not refused');
  assert.equal((await api('mining/review',{id:waiting,action:'Confirm'},owner)).status,200,'waiting requests can still be confirmed');
  assert.match((await json('admin?view=audit&area=Settings',null,owner)).rows[0].detail,/deposit requests paused/);
  const t2=(await json('mining',null,owner)).terms;
  assert.equal((await api('mining/settings',{...base,revision:t2.revision,id:uuid()},owner)).status,200);
  assert.equal((await json('mining',null,a)).terms.deposits_open,0,'leaving it out keeps the current setting');
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM mining_deposits').get().n,1);
});

test('Core deposit addresses remain available with demo deposits paused',async()=>{
  const {api,json,login}=setup({core:{confirmations:6,accountAddress:async id=>'test-address-'+id}});
  const owner=await login('owner@example.test'), user=await login('member@example.test');
  const terms=(await json('mining',null,owner)).terms;
  assert.equal((await api('mining/settings',{...terms,id:uuid(),deposits_open:0},owner)).status,200);
  const wallet=await json('mining',null,user);
  assert.equal(wallet.terms.deposits_open,0);
  assert.equal(wallet.depositAddress,'test-address-'+wallet.user.id);
  assert.equal((await api('mining/deposit',{id:uuid(),amount:'10'},user)).status,409);
  assert.equal((await api('mining/review',{id:uuid(),action:'Confirm'},owner)).status,403);
});

test('owner can pause new withdrawals while pending requests can be retried and reviewed',async()=>{
  const {api,json,login,sql}=setup();
  const owner=await login('owner@example.test'), user=await login('member@example.test');
  const wallet=await json('mining',null,user);
  sql.prepare("INSERT INTO demo_ledger VALUES(?,'seed',1000000,'Test credit',0)").run(wallet.user.id);
  const withdrawal={id:uuid(),amount:'0.5',address:'DDogepartyxxxxxxxxxxxxxxxxxxw1dfzr'};
  assert.equal((await api('mining/withdraw',withdrawal,user)).status,200);
  const change={...wallet.terms,id:uuid(),withdrawals_open:0};
  assert.equal((await api('mining/settings',change,user)).status,403);
  assert.equal((await api('mining/settings',change,owner)).status,200);
  assert.equal((await api('mining/withdraw',{...withdrawal,id:uuid()},user)).status,403);
  assert.equal((await api('mining/withdraw',withdrawal,user)).status,200);
  assert.equal((await api('mining/review',{id:withdrawal.id,action:'Declined'},owner)).status,200);
});

test('only the owner can configure automatic payouts or approve a selection',async()=>{
  let selected;
  const {api,json,login,sql}=setup({core:{accountAddress:async()=>null,approve:async ids=>{selected=ids;return true}}});
  const owner=await login('owner@example.test'),member=await login('member@example.test');
  const wallet=await json('mining',null,member);
  const settings={...wallet.terms,id:uuid(),auto_withdraw_limit:500000,payout_batch_size:20};
  assert.equal(wallet.terms.auto_withdraw_limit,0);
  assert.equal((await api('mining/settings',settings,member)).status,403);
  assert.equal((await api('mining/settings',{...settings,payout_batch_size:101},owner)).status,400);
  assert.equal((await api('mining/settings',settings,owner)).status,200);
  sql.exec("INSERT INTO core_wallet VALUES(1,'test')");
  sql.prepare("INSERT INTO demo_ledger VALUES(?,'seed',2000000,'Test credit',0)").run(wallet.user.id);
  const w={id:uuid(),amount:'0.5',address:'DDogepartyxxxxxxxxxxxxxxxxxxw1dfzr'};
  assert.equal((await api('mining/withdraw',w,member)).status,200);
  assert.equal((await api('mining/withdraw',w,member)).status,200);
  let state=await json('mining',null,member);
  assert.equal(state.withdrawals[0].status,'Approved');
  assert.equal(state.balance,1500000);
  const large={...w,id:uuid(),amount:'0.500001'};
  assert.equal((await api('mining/withdraw',large,member)).status,200);
  state=await json('mining',null,member);
  assert.equal(state.withdrawals.find(row=>row.id===large.id).status,'Pending');
  const review={id:uuid(),action:'Approve selected',withdrawals:[large.id]};
  assert.equal((await api('mining/review',review,member)).status,403);
  assert.equal((await api('mining/review',{...review,withdrawals:[]},owner)).status,400);
  assert.equal((await api('mining/review',review,owner)).status,200);
  assert.deepEqual(selected,[large.id]);
});

test('the staff system page reports the latest node probe without exposing it to ordinary users',async()=>{
  let probes=0;
  const {api,json,login,env}=setup();
  const owner=await login('owner@example.test'),user=await login('user@example.test');
  assert.equal((await json('admin?view=system',null,owner)).node,null);
  env.core={status:async()=>({checked:++probes,reachable:false})};
  assert.equal((await api('admin?view=system',null,user)).status,403);
  assert.equal(probes,0);
  assert.deepEqual((await json('admin?view=system',null,owner)).node,{checked:1,reachable:false});
});

test('only owners can publish footer links and stale edits preserve the current links',async()=>{
  const {api,json,login,sql}=setup();
  const owner=await login('owner@example.test'),viewer=await login('staff@example.test');
  const body={id:uuid(),revision:0,discord:'https://discord.gg/test',telegram:'https://t.me/testchannel',x:'https://x.com/test'};
  const save=(changes={},cookie=owner)=>api('admin/social',{...body,...changes},cookie);
  assert.equal((await json('public')).social.discord,'');
  assert.equal((await save({},viewer)).status,403);
  await api('admin/staff',{id:uuid(),email:'staff@example.test',role:'Viewer'},owner);
  assert.equal((await save({},viewer)).status,403);
  for(const x of ['javascript:alert(1)','http://x.com/test','https://x.com.example.test/test','https://user@x.com/test'])
    assert.equal((await save({x})).status,400);
  assert.equal((await save()).status,200);
  assert.equal((await save()).status,200);
  assert.equal((await save({id:uuid(),x:''})).status,409);
  const settings=(await json('admin?view=settings',undefined,owner)).social;
  assert.deepEqual(settings,{revision:1,discord:body.discord,telegram:body.telegram,x:body.x});
  assert.deepEqual((await json('public')).social,settings);
  assert.deepEqual((await json('mining',undefined,viewer)).social,settings);
  assert.equal((await save({id:uuid(),revision:1,telegram:''})).status,200);
  assert.equal((await json('public')).social.telegram,'');
  assert.equal(sql.prepare('SELECT count(*) AS n FROM social_settings').get().n,2);
  sql.close();
});

test('wallet balance purchases spend once, respect reservations and create ordinary mining contracts',async()=>{
  const {api,json,login,sql}=setup();
  const user=await login('miner@example.test'),owner=await login('owner@example.test');
  const account='uid-miner@example.test',sponsor='uid-owner@example.test';
  const purchase={id:uuid(),amount:'6',revision:0};
  const buy=(changes={},cookie=user)=>api('mining/purchase',{...purchase,...changes},cookie);
  assert.equal((await buy()).status,409);
  sql.prepare('INSERT INTO mining_referrals(owner,sponsor) VALUES(?,?)').run(account,sponsor);
  sql.prepare('INSERT INTO demo_ledger VALUES(?,?,?,?,?)').run(account,'initial',10000000,'Balance adjustment',Date.now());
  assert.equal((await buy({revision:1})).status,409);
  assert.equal((await buy({amount:'0.0000001'})).status,400);
  await api('admin/status',{id:uuid(),account,status:'Frozen',reason:'test'},owner);
  assert.equal((await buy()).status,423);
  await api('admin/status',{id:uuid(),account,status:'Active',reason:'test'},owner);
  const reserved={id:uuid(),amount:'4',address:'DDogepartyxxxxxxxxxxxxxxxxxxw1dfzr'};
  assert.equal((await api('mining/withdraw',reserved,user)).status,200);
  assert.equal((await buy({amount:'6.000001'})).status,409);
  const responses=await Promise.all([buy(),buy({id:uuid()})]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  const view=await responses.find(r=>r.ok).json();
  const bought=view.contracts[0],spent=view.ledger.filter(r=>r.description==='Hashpower purchase');
  assert.equal(view.balance,0);assert.equal(view.deposits.length,0);
  assert.equal(view.contracts.length,1);assert.equal(bought.mh,6);
  assert.equal(bought.end-bought.start,365*86400000);
  assert.equal(spent.length,1);assert.equal(spent[0].amount_micro,-6000000);
  assert.equal((await buy({id:bought.deposit})).status,200,'retry after balance is spent');
  assert.equal((await buy({id:bought.deposit,amount:'1'})).status,409);
  assert.equal((await buy({id:bought.deposit},owner)).status,409);
  assert.equal((await json('mining',undefined,owner)).balance,300000,'one referral commission');
  assert.equal((await json('admin?view=deposits&filter=All',undefined,owner)).total,0);
  assert.equal((await json('mining',undefined,user)).contracts.length,1);
  sql.close();
});

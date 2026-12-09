import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {accountApi} from '../worker/accounts.mjs';
import {deliverNotificationEmails,sendEmail} from '../worker/email.mjs';
import {runJobs} from '../worker/jobs.mjs';

function setup(extra){
  const sql=new DatabaseSync(':memory:');
  for(const {tag} of JSON.parse(readFileSync('drizzle/meta/_journal.json','utf8')).entries)sql.exec(readFileSync('drizzle/'+tag+'.sql','utf8'));
  const DB={prepare(q){return {bind(...args){const s=sql.prepare(q);return {run:()=>{const r=s.run(...args);return {meta:{changes:Number(r.changes)}}},first:()=>s.get(...args),all:()=>({results:s.all(...args)})}}}},batch(ops){sql.exec('BEGIN');try{for(const op of ops)op.run();sql.exec('COMMIT')}catch(e){sql.exec('ROLLBACK');throw e}}};
  const outbox=[];let fail=null;
  const env={DB,SUPABASE_URL:'https://provider.example',SUPABASE_PUBLISHABLE_KEY:'test',DOGEMINE_OWNER_EMAIL:'owner@example.test',DOGEMINE_SITE_URL:'https://dogemine.example',
    EMAIL_SENDER:async m=>{if(fail)return fail;outbox.push(m);return {ok:true,id:'e'+outbox.length}},...extra};
  const provider=async(url,opts)=>{const {email}=JSON.parse(opts.body);return url.pathname.endsWith('/otp')?Response.json({}):Response.json({access_token:'t',expires_in:3600,user:{email,id:'uid-'+email}})};
  const api=(path,body,cookie='')=>accountApi(new Request('https://site.test/api/'+path,{method:body?'POST':'GET',headers:{Origin:'https://site.test',Cookie:cookie},body:body&&JSON.stringify(body)}),env,provider);
  const json=async(...a)=>(await api(...a)).json();
  const login=async email=>{await api('auth/otp',{email});return (await api('auth/verify',{email,token:'123456'})).headers.get('Set-Cookie').split(';')[0]};
  return {sql,env,api,json,login,outbox,setFail:f=>fail=f};
}
const uuid=()=>crypto.randomUUID();

test('notifications are emailed once, with a link back to the site',async()=>{
  const {env,api,login,outbox,sql}=setup();
  const owner=await login('owner@example.test'),a=await login('a@example.test');
  const dep={id:uuid(),amount:'25'};await api('mining/deposit',dep,a);await api('mining/review',{id:dep.id,action:'Confirm'},owner);
  let r=await deliverNotificationEmails(env);
  assert.equal(r.sent,1);assert.equal(outbox[0].to,'a@example.test');assert.equal(outbox[0].subject,'DogeMine · Deposit confirmed');
  assert.match(outbox[0].text,/25\.000000 DOGE confirmed/);assert.match(outbox[0].text,/https:\/\/dogemine\.example\/mining-account#mining/);
  assert.match(outbox[0].html,/Open DogeMine/);assert.match(outbox[0].text,/no real funds move/);assert.equal(outbox[0].key,'notification/deposit:'+dep.id);
  r=await deliverNotificationEmails(env);assert.equal(r.sent,0,'never sent twice');
  assert.equal(sql.prepare("SELECT email_status FROM notifications WHERE id=?").get('deposit:'+dep.id).email_status,'sent');
});

test('users can turn email off; wallet accounts are never emailed',async()=>{
  const {env,api,json,login,outbox,sql}=setup();
  const owner=await login('owner@example.test'),a=await login('a@example.test');
  const adjust=amount=>api('admin/adjust',{id:uuid(),account:'uid-a@example.test',amount,reason:'test'},owner);
  await adjust('1');
  assert.equal((await api('notifications/preferences',{email:'no'},a)).status,400);
  assert.deepEqual(await json('notifications/preferences',{email:false},a),{emailNotifications:false});
  assert.equal((await json('mining',null,a)).user.emailNotifications,false);
  await adjust('2');await deliverNotificationEmails(env);
  assert.equal(outbox.length,0,'queued and new notifications are not emailed after opting out');
  await json('notifications/preferences',{email:true},a);await adjust('3');await deliverNotificationEmails(env);
  assert.equal(outbox.length,1);assert.match(outbox[0].text,/\+3\.000000 DOGE/);
  // Wallet accounts
  const w=(await api('auth/wallet',{address:'DDogepartyxxxxxxxxxxxxxxxxxxw1dfzr'})).headers.get('Set-Cookie').split(';')[0];
  await api('admin/adjust',{id:uuid(),account:'wallet:DDogepartyxxxxxxxxxxxxxxxxxxw1dfzr',amount:'1',reason:'test'},owner);
  await deliverNotificationEmails(env);assert.equal(outbox.length,1);
  assert.equal(sql.prepare("SELECT email_status FROM notifications WHERE account LIKE 'wallet:%'").get().email_status,'no-email');
  assert.equal((await api('notifications/preferences',{email:true},w)).status,400);
});

test('failed sends retry up to five times; permanent errors stop at once; stale ones expire',async()=>{
  const {env,api,login,outbox,sql,setFail}=setup();
  const owner=await login('owner@example.test');await login('a@example.test');
  await api('admin/adjust',{id:uuid(),account:'uid-a@example.test',amount:'1',reason:'test'},owner);
  setFail({ok:false,retry:true,error:'Resend 503: unavailable'});
  for(let i=0;i<4;i++){const r=await deliverNotificationEmails(env);assert.equal(r.failed,1)}
  assert.equal(sql.prepare('SELECT email_status,email_attempts FROM notifications').get().email_status,null,'still queued after 4 tries');
  await deliverNotificationEmails(env);
  assert.deepEqual({...sql.prepare('SELECT email_status,email_attempts FROM notifications').get()},{email_status:'failed',email_attempts:5});
  await api('admin/adjust',{id:uuid(),account:'uid-a@example.test',amount:'2',reason:'test'},owner);
  setFail({ok:false,retry:false,error:'Resend 422: invalid from'});await deliverNotificationEmails(env);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM notifications WHERE email_status='failed'").get().n,2);
  setFail(null);
  await api('admin/adjust',{id:uuid(),account:'uid-a@example.test',amount:'3',reason:'test'},owner);
  sql.exec("UPDATE notifications SET created=created-4*86400000 WHERE email_status IS NULL");
  await deliverNotificationEmails(env);assert.equal(outbox.length,0);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM notifications WHERE email_status='expired'").get().n,1);
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM email_log WHERE ok=0').get().n,6);
});

test('without email settings nothing is queued forever, and the console says so',async()=>{
  const {env,api,json,login}=setup({EMAIL_SENDER:undefined});
  const owner=await login('owner@example.test');
  await api('admin/adjust',{id:uuid(),account:'uid-owner@example.test',amount:'1',reason:'test'},owner);
  const r=await deliverNotificationEmails(env);assert.equal(r.configured,false);assert.equal(r.skipped,1);
  const view=await json('admin?view=system',null,owner);assert.equal(view.email.configured,false);assert.equal(view.email.pending,0);
  const t=await api('admin/email-test',{id:uuid()},owner);assert.equal(t.status,400);assert.match((await t.json()).error,/RESEND_API_KEY/);
});

test('owners can send a test email; jobs deliver the queue and report it',async()=>{
  const {env,api,json,login,outbox}=setup();
  const owner=await login('owner@example.test'),a=await login('a@example.test');
  assert.equal((await api('admin/email-test',{id:uuid()},a)).status,403);
  assert.equal((await api('admin/email-test',{id:uuid()},owner)).status,200);
  assert.equal(outbox[0].to,'owner@example.test');assert.equal(outbox[0].subject,'DogeMine · Test email');
  await api('admin/adjust',{id:uuid(),account:'uid-a@example.test',amount:'1',reason:'test'},owner);
  const job=await runJobs(env,'schedule');assert.equal(job.emailsSent,2,'balance credit + owner daily summary');
  const view=await json('admin?view=system',null,owner);
  assert.equal(view.email.configured,true);assert.equal(view.email.sent24,3);assert.equal(view.email.log[0].ok,1);
});

test('Resend receives the documented request',async()=>{
  const calls=[],real=globalThis.fetch;
  globalThis.fetch=async(url,opts)=>{calls.push([url,opts]);return Response.json({id:'re_123'})};
  try{
    const r=await sendEmail({RESEND_API_KEY:'re_test',DOGEMINE_EMAIL_FROM:'DogeMine <notify@mail.example.com>'},{to:'a@example.test',subject:'S',text:'T',html:'<p>H</p>',key:'notification/x'});
    assert.deepEqual(r,{ok:true,id:'re_123'});
    const [url,opts]=calls[0];
    assert.equal(url,'https://api.resend.com/emails');assert.equal(opts.method,'POST');
    assert.equal(opts.headers.Authorization,'Bearer re_test');assert.equal(opts.headers['Idempotency-Key'],'notification/x');
    assert.deepEqual(JSON.parse(opts.body),{from:'DogeMine <notify@mail.example.com>',to:['a@example.test'],subject:'S',text:'T',html:'<p>H</p>'});
    globalThis.fetch=async()=>Response.json({message:'The domain is not verified'},{status:403});
    assert.deepEqual(await sendEmail({RESEND_API_KEY:'re_test',DOGEMINE_EMAIL_FROM:'x@y.z'},{to:'a@b.c',subject:'S',text:'T',html:'H'}),{ok:false,retry:false,error:'Resend 403: The domain is not verified'});
    globalThis.fetch=async()=>{throw new Error('network down')};
    assert.equal((await sendEmail({RESEND_API_KEY:'k',DOGEMINE_EMAIL_FROM:'x@y.z'},{to:'a@b.c',subject:'S',text:'T',html:'H'})).retry,true);
  }finally{globalThis.fetch=real}
});

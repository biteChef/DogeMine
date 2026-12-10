import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,readdirSync,readFileSync,existsSync,renameSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {signS3} from '../scripts/node-runtime.mjs';

// The production server (scripts/start.mjs), run as a real process against stand-ins for Supabase
// and S3-compatible storage.

test('S3 request signing matches the AWS Signature Version 4 reference example',()=>{
  // "GET Object" example from the Amazon S3 API reference (Signature Version 4, header authentication).
  const h=signS3({method:'GET',url:'https://examplebucket.s3.amazonaws.com/test.txt',headers:{Range:'bytes=0-9'},
    accessKey:'AKIAIOSFODNN7EXAMPLE',secretKey:'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',region:'us-east-1',date:new Date('2013-05-24T00:00:00Z')});
  assert.equal(h.authorization,'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
});

const listen=handler=>new Promise(r=>{const s=http.createServer(handler);s.listen(0,'127.0.0.1',()=>r(s))});
const body=req=>new Promise(r=>{const c=[];req.on('data',d=>c.push(d));req.on('end',()=>r(Buffer.concat(c).toString()))});
const freePort=async()=>{const s=await listen(()=>{});const p=s.address().port;await new Promise(r=>s.close(r));return p};

function startServer(env){
  const child=spawn(process.execPath,['--no-warnings','scripts/start.mjs'],{env:{PATH:process.env.PATH,...env},stdio:['ignore','pipe','pipe']});
  let out='';child.stdout.on('data',d=>out+=d);child.stderr.on('data',d=>out+=d);
  const exited=new Promise(r=>child.on('exit',code=>r(code)));
  return {child,exited,log:()=>out};
}
async function waitFor(fn,ms=10000){
  const until=Date.now()+ms;
  for(;;){try{const v=await fn();if(v)return v}catch{}if(Date.now()>until)throw Error('timed out');await new Promise(r=>setTimeout(r,100))}
}

test('the server refuses to start with missing or wrong settings, and says which',async()=>{
  const {exited,log}=startServer({DOGEMINE_SITE_URL:'http://insecure.example',BACKUP_S3_BUCKET:'b',TURNSTILE_SITE_KEY:'x'});
  assert.equal(await exited,1);
  for(const m of ['DOGEMINE_SITE_URL looks wrong','DOGEMINE_OWNER_EMAIL is not set','SUPABASE_URL is not set','SUPABASE_PUBLISHABLE_KEY is not set','missing BACKUP_S3_ENDPOINT','TURNSTILE_SECRET_KEY, or neither'])
    assert.match(log(),new RegExp(m),m);
});

test('production server: HTTPS-only session, security headers, health check, jobs, backups and clean shutdown',async t=>{
  // Stand-in for Supabase's email-code endpoints
  const auth=await listen(async(req,res)=>{
    const {email,token}=JSON.parse(await body(req));
    res.setHeader('Content-Type','application/json');
    if(req.url==='/auth/v1/otp')return res.end('{}');
    if(token!=='123456'){res.statusCode=400;return res.end('{"error_code":"otp_expired"}')}
    res.end(JSON.stringify({access_token:'t',expires_in:3600,user:{id:'uid-'+email,email}}));
  });
  // Stand-in for an S3-compatible bucket (path-style), checking every request's signature
  const objects=new Map(),badSignatures=[];
  const s3=await listen(async(req,res)=>{
    const data=await body(req),url='http://'+req.headers.host+req.url;
    const signed=Object.fromEntries(Object.entries(req.headers).filter(([k])=>k==='content-type'));
    const again=signS3({method:req.method,url,headers:signed,body:req.method==='PUT'?data:'',accessKey:'KEY',secretKey:'SECRET',region:'us-east-1',
      date:new Date(req.headers['x-amz-date'].replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/,'$1-$2-$3T$4:$5:$6Z'))});
    if(again.authorization!==req.headers.authorization)badSignatures.push(req.method+' '+req.url);
    const key=decodeURIComponent(new URL(url).pathname.replace(/^\/bucket\//,''));
    if(req.method==='PUT'){objects.set(key,data);return res.end()}
    if(req.method==='DELETE'){objects.delete(key);res.statusCode=204;return res.end()}
    if(req.url.startsWith('/bucket/?')){
      const prefix=new URL(url).searchParams.get('prefix');
      res.setHeader('Content-Type','application/xml');
      return res.end('<ListBucketResult>'+[...objects].filter(([k])=>k.startsWith(prefix)).map(([k,v])=>'<Contents><Key>'+k+'</Key><LastModified>2026-12-08T00:00:00.000Z</LastModified><Size>'+v.length+'</Size></Contents>').join('')+'</ListBucketResult>');
    }
    if(objects.has(key))return res.end(objects.get(key));
    res.statusCode=404;res.end('<Error><Code>NoSuchKey</Code></Error>');
  });
  t.after(()=>{auth.close();s3.close()});
  const dataDir=mkdtempSync(path.join(tmpdir(),'dogemine-')),port=await freePort(),site='https://dogemine.example.test';
  const env={DOGEMINE_SITE_URL:site,DOGEMINE_OWNER_EMAIL:'owner@example.test',SUPABASE_URL:'http://127.0.0.1:'+auth.address().port,SUPABASE_PUBLISHABLE_KEY:'pk',
    DATA_DIR:dataDir,PORT:String(port),HOST:'127.0.0.1',BACKUP_S3_ENDPOINT:'http://127.0.0.1:'+s3.address().port,BACKUP_S3_BUCKET:'bucket',
    BACKUP_S3_ACCESS_KEY:'KEY',BACKUP_S3_SECRET_KEY:'SECRET',BACKUP_S3_PATH_STYLE:'true',BACKUP_S3_FOLDER:'dogemine',DOGEMINE_TRUST_PLATFORM_IDENTITY:'true'};
  const server=startServer(env);
  t.after(()=>server.child.kill('SIGKILL'));
  const base='http://127.0.0.1:'+port;
  const health=await waitFor(async()=>{const r=await fetch(base+'/healthz');return r.ok&&r.json()});
  assert.deepEqual(health,{ok:true,schema:'0017_balance_purchases'});

  // Pages: same caching as the Worker build, security headers including HSTS (the public site is https)
  const page=await fetch(base+'/');
  assert.equal(page.status,200);assert.equal(page.headers.get('cache-control'),'no-cache');
  assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert.match(page.headers.get('strict-transport-security'),/max-age/);
  assert.equal((await fetch(base+'/style.css')).headers.get('cache-control'),'public, max-age=300');
  assert.equal((await fetch(base+'/app.js')).status,404,'retired files are not served');
  assert.equal((await fetch(base+'/..%2Fpackage.json')).status,404,'no files outside public/');

  // Email sign-in: requests must come from the public https origin; the session cookie is __Host- and Secure
  const post=(p,data,headers={})=>fetch(base+p,{method:'POST',headers:{'Content-Type':'application/json',Origin:site,'CF-Connecting-IP':'198.51.100.7',...headers},body:JSON.stringify(data)});
  assert.equal((await post('/api/auth/otp',{email:'a@example.test'},{Origin:'http://127.0.0.1:'+port})).status,403,'other origins are refused');
  assert.equal((await post('/api/auth/otp',{email:'a@example.test'})).status,200);
  const signed=await post('/api/auth/verify',{email:'a@example.test',token:'123456'});
  assert.equal(signed.status,200);
  const cookie=signed.headers.get('set-cookie');
  assert.match(cookie,/^__Host-dm_session=/);assert.match(cookie,/Secure/);assert.match(cookie,/HttpOnly/);
  const me=await (await fetch(base+'/api/account',{headers:{Cookie:cookie.split(';')[0]}})).json();
  assert.equal(me.user.email,'a@example.test');
  // Platform identity headers are never trusted on this server, even if the setting is present
  assert.equal((await fetch(base+'/api/account',{headers:{'oai-authenticated-user-email':'owner@example.test','oai-authenticated-user-id':'owner'}})).status,401);
  // Oversized requests are cut off
  assert.equal((await post('/api/auth/otp',{email:'x'.repeat(1100000)})).status,413);

  // The first background job run stores today's backup locally and off-site
  const today='dogemine-backup-'+new Date().toISOString().slice(0,10)+'.json';
  await waitFor(()=>existsSync(path.join(dataDir,'backups',today))&&objects.has('dogemine/'+today));
  assert.deepEqual(badSignatures,[]);
  assert.equal(JSON.parse(objects.get('dogemine/'+today)).format,'dogemine-backup');
  assert.ok(existsSync(path.join(dataDir,'dogemine.sqlite')));

  // Command-line backup (e.g. before an update) works while the server is running
  const cli=spawnSync(process.execPath,['--no-warnings','scripts/backup.mjs'],{env:{PATH:process.env.PATH,DATA_DIR:dataDir},encoding:'utf8'});
  assert.equal(cli.status,0,cli.stderr);
  const manual=readdirSync(path.join(dataDir,'backups')).find(f=>f.startsWith('manual-'));
  assert.ok(manual);assert.ok(JSON.parse(readFileSync(path.join(dataDir,'backups',manual),'utf8')).tables.accounts.some(a=>a.email==='a@example.test'));

  // docker stop sends SIGTERM: the server stops cleanly
  server.child.kill('SIGTERM');
  assert.equal(await server.exited,0);
  assert.match(server.log(),/stopped cleanly/);
  assert.match(server.log(),/off-site in bucket/);

  // Starting again on the same data keeps everything and applies no migrations
  const again=startServer(env);t.after(()=>again.child.kill('SIGKILL'));
  await waitFor(async()=>(await fetch(base+'/healthz')).ok);
  assert.equal((await fetch(base+'/api/account',{headers:{Cookie:cookie.split(';')[0]}})).status,200,'sessions survive a restart');
  assert.doesNotMatch(again.log(),/migrated/);
  again.child.kill('SIGTERM');assert.equal(await again.exited,0);

  // Disaster recovery, as in docs/deploy-digitalocean.md: rebuild a database from a backup, swap it in, start
  const restored=path.join(dataDir,'restored.sqlite');
  const r=spawnSync(process.execPath,['--no-warnings','scripts/restore.mjs',path.join(dataDir,'backups',manual),restored],{encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/Restore rehearsal passed/);
  renameSync(path.join(dataDir,'dogemine.sqlite'),path.join(dataDir,'dogemine.sqlite.old'));
  for(const f of ['-wal','-shm'])rmSync(path.join(dataDir,'dogemine.sqlite'+f),{force:true});
  renameSync(restored,path.join(dataDir,'dogemine.sqlite'));
  const back=startServer(env);t.after(()=>back.child.kill('SIGKILL'));
  await waitFor(async()=>(await fetch(base+'/healthz')).ok);
  assert.equal((await fetch(base+'/api/account',{headers:{Cookie:cookie.split(';')[0]}})).status,401,'sessions are not in backups, so everyone signs in again');
  assert.equal((await post('/api/auth/verify',{email:'a@example.test',token:'123456'})).status,200);
  assert.doesNotMatch(back.log(),/migrated/,'a restored database is already up to date');
  back.child.kill('SIGTERM');assert.equal(await back.exited,0);
});

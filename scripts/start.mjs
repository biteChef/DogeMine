// Production server for DogeMine on your own machine (a DigitalOcean droplet, in Docker or not).
//   npm start
// Runs the same request handler as the Cloudflare Worker build (worker/app.mjs), with:
//   • a SQLite database file in DATA_DIR (default ./data, or /data in Docker), migrated on start
//   • background jobs every JOB_MINUTES (default 5): rewards, rate feed, emails, daily backup
//   • daily backups in DATA_DIR/backups, plus an off-site copy in DigitalOcean Spaces if configured
//   • GET /healthz for Docker and uptime monitors
// It expects to sit behind Cloudflare (a Cloudflare Tunnel, or a proxy that only Cloudflare can reach).
// Settings are environment variables; see .env.example and docs/deploy-digitalocean.md.
import {coreRpc,openCoreWallet} from './core-wallet.mjs';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {runJobs} from '../worker/jobs.mjs';
import {appFetch} from '../worker/app.mjs';
import {root,requireNode,openDatabase,folderStore,s3Store,mirroredStore,diskAssets,serveNode} from './node-runtime.mjs';

requireNode('npm start');
const e=process.env,stamp=()=>new Date().toISOString();
const say=(...a)=>console.log(stamp(),...a),warn=(...a)=>console.warn(stamp(),...a);

// ── Settings ───────────────────────────────────────────────────────────────
const problems=[];
const need=(name,check,hint)=>{if(!e[name])problems.push(name+' is not set. '+hint);else if(check&&!check(e[name]))problems.push(name+' looks wrong. '+hint)};
need('DOGEMINE_SITE_URL',v=>/^https:\/\/[^/]+\/?$/.test(v),'Set it to the public address, e.g. https://dogemine.example.com (https, no path).');
need('DOGEMINE_OWNER_EMAIL',v=>/^[^@\s]+@[^@\s]+$/.test(v),'The email address of the site owner (signs in to Admin).');
need('SUPABASE_URL',v=>/^https?:\/\//.test(v),'Supabase → Project Settings → API → Project URL.');
need('SUPABASE_PUBLISHABLE_KEY',null,'Supabase → Project Settings → API keys → publishable (anon) key.');
const s3Keys=['BACKUP_S3_ENDPOINT','BACKUP_S3_BUCKET','BACKUP_S3_ACCESS_KEY','BACKUP_S3_SECRET_KEY'];
const s3Set=s3Keys.filter(k=>e[k]);
if(s3Set.length&&s3Set.length<4)problems.push('Off-site backups need all of '+s3Keys.join(', ')+' (missing '+s3Keys.filter(k=>!e[k]).join(', ')+').');
if(Boolean(e.TURNSTILE_SITE_KEY)!==Boolean(e.TURNSTILE_SECRET_KEY))problems.push('Set both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY, or neither.');
if(problems.length){
  console.error('\n  DogeMine cannot start. Fix these settings (in .env when using Docker):\n'+problems.map(p=>'   • '+p).join('\n')+'\n');
  process.exit(1);
}
const siteUrl=e.DOGEMINE_SITE_URL.replace(/\/$/,'');
const port=Number(e.PORT)||8787,host=e.HOST||'0.0.0.0';
const dataDir=path.resolve(e.DATA_DIR||path.join(root,'data'));
const dbFile=path.join(dataDir,'dogemine.sqlite'),fresh=!existsSync(dbFile);
const jobMinutes=Math.max(1,Number(e.JOB_MINUTES)||5);

// ── Database and storage ───────────────────────────────────────────────────
const {sql,DB,applied,schema}=await openDatabase(dbFile,{log:m=>say(m.trim())});
const local=folderStore(path.join(dataDir,'backups'));
const offsite=s3Set.length?s3Store({endpoint:e.BACKUP_S3_ENDPOINT,bucket:e.BACKUP_S3_BUCKET,accessKey:e.BACKUP_S3_ACCESS_KEY,secretKey:e.BACKUP_S3_SECRET_KEY,
  region:e.BACKUP_S3_REGION||'us-east-1',folder:e.BACKUP_S3_FOLDER?e.BACKUP_S3_FOLDER.replace(/^\/|\/$/g,'')+'/':'',pathStyle:e.BACKUP_S3_PATH_STYLE==='true'}):null;

// Everything the Worker code reads from `env`. Unset optional values stay undefined.
// (DOGEMINE_TRUST_PLATFORM_IDENTITY is deliberately not passed: it is only for hosts that sign users in for you.)
const pass=['SUPABASE_URL','SUPABASE_PUBLISHABLE_KEY','DOGEMINE_OWNER_EMAIL','DOGEMINE_JOB_SECRET',
  'RESEND_API_KEY','DOGEMINE_EMAIL_FROM','TURNSTILE_SITE_KEY','TURNSTILE_SECRET_KEY','DOGEMINE_CONTACT_EMAIL',
  'DOGEMINE_OPERATOR_NAME','DOGEMINE_BACKUP_DAYS'];
const env={DB,BACKUPS:offsite?mirroredStore(local,offsite):local,DOGEMINE_SITE_URL:siteUrl};
for(const k of pass)if(e[k])env[k]=e[k];

const mode=e.DOGE_PAYMENT_MODE||'demo';
if(!['demo','core'].includes(mode))throw Error('Unknown DOGE_PAYMENT_MODE');
if(mode==='core')env.core=await openCoreWallet(sql,coreRpc(e),Number(e.DOGE_CONFIRMATIONS||6));
else if(sql.prepare('SELECT 1 FROM core_wallet').get())throw Error('Live database requires DOGE_PAYMENT_MODE=core');

// ── HTTP ───────────────────────────────────────────────────────────────────
// Same caching as the Worker build: pages are revalidated, other files cached for 5 minutes.
const asset=diskAssets({cache:p=>p.endsWith('.html')||p==='/'?'no-cache':'public, max-age=300'});
const handle=request=>appFetch(request,env,{asset});
// Behind Cloudflare the visitor's address arrives in CF-Connecting-IP. If the server is reachable some
// other way, set TRUST_CLOUDFLARE_IP=false so the header can't be faked (the socket address is used).
const trustCf=e.TRUST_CLOUDFLARE_IP!=='false';
const clientIp=req=>trustCf?req.headers['cf-connecting-ip']||null:req.socket.remoteAddress;
let stopping=false;
const health=async(req,res)=>{
  if(req.url!=='/healthz')return false;
  let ok=!stopping;try{sql.prepare('SELECT 1').get()}catch{ok=false}
  res.writeHead(ok?200:503,{'Content-Type':'application/json','Cache-Control':'no-store'});
  res.end(JSON.stringify({ok,schema}));
  return true;
};
const logRequests=e.LOG_REQUESTS==='true';
const server=await serveNode(handle,{port,host,publicOrigin:new URL(siteUrl).origin,clientIp,extra:health,
  log:(req,status,ms)=>{if(status>=500||logRequests&&req.url.startsWith('/api/'))say(req.method,req.url.split('?')[0],status,ms+'ms')}});

say(`DogeMine is running${fresh?' (new database)':''}
  Public address    ${siteUrl}
  Listening on      http://${host}:${port}  (health check: /healthz)
  Data folder       ${dataDir}
  Database schema   ${schema}${applied.length?' ('+applied.length+' migration'+(applied.length>1?'s':'')+' applied now)':''}
  Owner             ${e.DOGEMINE_OWNER_EMAIL}
  Email             ${e.RESEND_API_KEY?'Resend':'not configured (notification emails are skipped)'}
  Bot check         ${e.TURNSTILE_SECRET_KEY?'Turnstile on':'off'}
  Backups           daily in ${path.join(dataDir,'backups')}${offsite?' + off-site in '+e.BACKUP_S3_BUCKET:' (no off-site copy configured)'}
  Background jobs   every ${jobMinutes} min`);

// ── Background jobs (the Worker's cron trigger) ────────────────────────────
let running=null;
async function jobTick(){
  if(running||stopping)return;
  running=Promise.all([env.core?.poll().catch(err=>warn('Dogecoin payment processing:',err.message)),runJobs(env,'schedule')]).then(([,jobs])=>jobs).then(r=>{if(!r.ok)warn('background jobs failed:',r.error)}).catch(err=>warn('background jobs crashed:',err))
    .finally(()=>{running=null});
  await running;
}
setTimeout(jobTick,3000);
const timer=setInterval(jobTick,jobMinutes*60000);

// ── Shutdown (docker stop / Ctrl+C): finish requests and jobs, then close the database ──
async function stop(signal){
  if(stopping)return;stopping=true;say('received '+signal+', shutting down…');
  clearInterval(timer);
  const force=setTimeout(()=>{warn('forced exit after 20 s');process.exit(1)},20000);force.unref();
  await new Promise(r=>server.close(r));
  if(running)await running;
  try{sql.close()}catch{}
  say('stopped cleanly');process.exit(0);
}
process.on('SIGTERM',()=>stop('SIGTERM'));
process.on('SIGINT',()=>stop('SIGINT'));

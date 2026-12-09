// Local development server for DogeMine.
//   node scripts/dev.mjs            → http://localhost:8787
//   PORT=3000 node scripts/dev.mjs  → custom port
//   RESET=1 node scripts/dev.mjs    → start with a fresh database
//   DOGEMINE_DB=path.sqlite …       → use another database file (e.g. a restored backup)
//   JOB_MINUTES=5 (default)         → how often background jobs run locally
//
// Runs the real Worker code (worker/*.mjs) against a local SQLite file that
// stands in for the D1 binding, and serves public/ straight from disk so edits
// show up on reload. Email sign-in is replaced by a local stand-in: the
// sign-in code is printed in this terminal instead of being emailed.
// Development only: never expose this server to other machines.
import {existsSync,rmSync} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {runJobs} from '../worker/jobs.mjs';
import {appFetch} from '../worker/app.mjs';
import {root,requireNode,openDatabase,folderStore,diskAssets,serveNode} from './node-runtime.mjs';

requireNode('npm run dev');
const port=Number(process.env.PORT)||8787;
const ownerEmail=(process.env.DOGEMINE_OWNER_EMAIL||'owner@dogemine.local').toLowerCase();
const paymentMode=process.env.DOGEMINE_DEV_PAYMENTS||'preview';
if(!['preview','demo'].includes(paymentMode))throw Error('DOGEMINE_DEV_PAYMENTS must be preview or demo');
const dataDir=path.join(root,'.dev-data'),dbFile=process.env.DOGEMINE_DB?path.resolve(process.env.DOGEMINE_DB):path.join(dataDir,'dogemine.sqlite');

// ── Database: SQLite file with a D1-shaped wrapper ─────────────────────────
if(process.env.RESET)for(const f of [dbFile,dbFile+'-wal',dbFile+'-shm'])rmSync(f,{force:true});
const fresh=!existsSync(dbFile);
const {DB,sql}=await openDatabase(dbFile);
if(sql.prepare('SELECT 1 FROM core_wallet').get())throw Error('Use a demo database for local previews.');

// ── Local stand-in for the Supabase email-code provider ────────────────────
const codes=new Map();
async function localAuth(url,opts){
  const {email,token}=JSON.parse(opts.body);
  if(url.pathname.endsWith('/otp')){
    const code=String(crypto.getRandomValues(new Uint32Array(1))[0]%1e6).padStart(6,'0');
    codes.set(email,{code,expires:Date.now()+10*60000});
    console.log('\n  ✉  Sign-in code for '+email+': '+code+'\n');
    return Response.json({});
  }
  const entry=codes.get(email);
  if(!entry||entry.expires<Date.now()||entry.code!==token)return Response.json({error_code:'otp_expired'},{status:400});
  codes.delete(email);
  const id='local-'+Buffer.from(email).toString('hex').slice(0,24);
  return Response.json({access_token:'local',expires_in:3600,user:{id,email}});
}
// Notification emails: printed here, unless real Resend settings are given, e.g.
//   RESEND_API_KEY=re_… DOGEMINE_EMAIL_FROM="DogeMine <notify@mail.example.com>" npm run dev
const emailEnv=process.env.RESEND_API_KEY?{RESEND_API_KEY:process.env.RESEND_API_KEY,DOGEMINE_EMAIL_FROM:process.env.DOGEMINE_EMAIL_FROM}:
  {EMAIL_SENDER:async m=>{console.log('\n  ✉  Email to '+m.to+' · '+m.subject+'\n     '+m.text.split('\n').slice(2,3).join('')+'\n');return {ok:true,id:'local-'+Date.now()}}};
// Automatic daily backups go to .dev-data/backups/ (a stand-in for the Cloudflare R2 bucket).
const folder=folderStore(path.join(dataDir,'backups'));
const env={...emailEnv,BACKUPS:folder,DOGEMINE_BACKUP_DAYS:process.env.DOGEMINE_BACKUP_DAYS,DOGEMINE_SITE_URL:process.env.DOGEMINE_SITE_URL||'http://localhost:'+port,DB,SUPABASE_URL:'http://auth.local',SUPABASE_PUBLISHABLE_KEY:'local-dev',DOGEMINE_OWNER_EMAIL:ownerEmail};

if(paymentMode==='preview'){
  env.previewDepositAddress=id=>{
    const address='DOGEMINE-PREVIEW-'+createHash('sha256').update(id).digest('hex').slice(0,22);
    sql.prepare('INSERT OR IGNORE INTO preview_addresses SELECT ?,? WHERE COALESCE((SELECT issue_addresses FROM mining_settings ORDER BY revision DESC LIMIT 1),1)=1').run(id,address);
    return sql.prepare('SELECT address FROM preview_addresses WHERE owner=?').get(id)?.address??null;
  };
}
const handle=request=>appFetch(request,env,{asset:diskAssets(),send:localAuth});
const jobMinutes=Math.max(1,Number(process.env.JOB_MINUTES)||5);
await serveNode(handle,{port,host:'127.0.0.1',devCookies:true,log:(req,status)=>{if(req.url.startsWith('/api/'))console.log('  '+req.method+' '+req.url+' → '+status)}});
console.log(`
  DogeMine dev server${fresh?' (new database)':''}
  ─────────────────────────────────────────────
  Wallet mode        ${paymentMode}
  Deposit page       http://localhost:${port}/mining-account#deposit
  Landing page       http://localhost:${port}/
  Shared dashboard   http://localhost:${port}/mining-account
  Owner email        ${ownerEmail}   (sign in with this to see Admin)
  Database           ${path.relative(root,dbFile)}   (RESET=1 to wipe)
  Background jobs    every ${jobMinutes} min (Admin → System → Run now)

  Sign-in codes are printed here instead of emailed. Ctrl+C to stop.
`);
async function jobTick(){
  const r=await runJobs(env,'schedule').catch(e=>({ok:false,error:e.message}));
  if(!r.ok)console.warn('  ⚠ background jobs failed:',r.error);
  else if(r.rewards||r.summaries)console.log('  ⏱ jobs: '+r.rewards+' reward credits, '+r.summaries+' daily summaries');
}
setTimeout(jobTick,1500);setInterval(jobTick,jobMinutes*60000);

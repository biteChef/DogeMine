import {sharedMining} from './mining.mjs';
import {adminApi,supportApi,notificationsRead,socialSettings} from './admin.mjs';
import {ledgerTerms} from './rates.mjs';
import {runJobs} from './jobs.mjs';
import {verifyDogeSignature,waAddressHash} from './wallet-auth.mjs';
import {exportAccount,deleteAccount} from './privacy.mjs';
const cookieName='__Host-dm_session';
const cookie=(value,age)=>cookieName+'='+value+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age='+age;
export function reply(body,status=200,headers={}){
  return Response.json(body,{status,headers:{'Cache-Control':'private, no-store',...headers}});
}
async function digest(value){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
// Platform identity headers are only trusted when the host strips client-supplied copies
// (the staging Site does). Set DOGEMINE_TRUST_PLATFORM_IDENTITY=true there; never elsewhere.
const trustPlatformIdentity=env=>String(env.DOGEMINE_TRUST_PLATFORM_IDENTITY||'').toLowerCase()==='true';
const sessionRefresh=3600000;// extend a sliding session at most once an hour
// Cloudflare Turnstile (bot check) on sign-up steps. Off unless TURNSTILE_SECRET_KEY and TURNSTILE_SITE_KEY are set.
const turnstileOn=env=>Boolean(env.TURNSTILE_SECRET_KEY&&env.TURNSTILE_SITE_KEY);
async function turnstilePassed(env,token,ip){
  if(!turnstileOn(env))return true;
  if(typeof token!=='string'||!token||token.length>2048)return false;
  const form=new FormData();form.append('secret',env.TURNSTILE_SECRET_KEY);form.append('response',token);if(ip)form.append('remoteip',ip);
  try{
    const res=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',body:form,signal:AbortSignal.timeout(8000)});
    return Boolean((await res.json()).success);
  }catch{return false}// fail closed: a missing check never lets a request through
}
const botCheckFailed=()=>reply({error:'Please complete the security check and try again.',botCheck:true},400);
export async function accountApi(req,env,send=fetch){
  const url=new URL(req.url),route=url.pathname,now=Date.now();
  if(route==='/api/jobs/run'){
    // For hosts without a cron trigger: an external scheduler may call this with the shared secret.
    const secret=env.DOGEMINE_JOB_SECRET;
    if(!secret||req.method!=='POST'||req.headers.get('Authorization')!=='Bearer '+secret)return reply({error:'Not found.'},404);
    return reply(await runJobs(env,'endpoint',now));
  }
  if(route==='/api/public'){
    // Public, unauthenticated: whether wallet (in-browser) sign-in is enabled, and the terms
    // the browser needs to simulate a wallet account locally.
    if(req.method!=='GET')return reply({error:'Method unavailable.'},405);
    const t=await ledgerTerms(env.DB);
    return reply({social:await socialSettings(env.DB),livePayments:Boolean(env.core),walletLogin:Boolean(t.wallet_login),walletVerify:Boolean(t.wallet_login&&(env.core||t.wallet_verify)),turnstileSiteKey:turnstileOn(env)?env.TURNSTILE_SITE_KEY:null,
      contact:env.DOGEMINE_CONTACT_EMAIL||env.DOGEMINE_OWNER_EMAIL||null,operator:env.DOGEMINE_OPERATOR_NAME||null,terms:{revision:t.revision,mode:t.mode,price:t.price,days:t.days,daily:t.daily,commission:t.commission,credit:t.credit,min_withdraw:t.min_withdraw,daily_withdraw:t.daily_withdraw,session_days:t.session_days}});
  }
  const isRead=['/api/account','/api/account/export','/api/mining','/api/admin','/api/support','/api/auth/sessions','/api/admin/backup'].includes(route);
  if(req.method!==(isRead?'GET':'POST'))return reply({error:'Method unavailable.'},405);
  if(!isRead&&req.headers.get('Origin')!==url.origin)return reply({error:'Invalid origin.'},403);
  // Start a sliding DogeMine session for an account (used by email and wallet sign-in).
  const startSession=async(accountId,terms,extra=[])=>{
    const token=crypto.randomUUID()+crypto.randomUUID(),hash=await digest(token),ttl=terms.session_days*86400;
    await env.DB.batch([...extra,
      env.DB.prepare('INSERT INTO sessions(token_hash,account_id,expires_at,created,seen,agent) VALUES(?,?,?,?,?,?)').bind(hash,accountId,now+ttl*1000,now,now,String(req.headers.get('User-Agent')||'').slice(0,200)),
      env.DB.prepare('DELETE FROM sessions WHERE account_id=? AND expires_at<=?').bind(accountId,now)
    ]);
    return reply({verified:true},200,{'Set-Cookie':cookie(token,ttl)});
  };
  if(route==='/api/auth/wallet'||route==='/api/auth/wallet/verify'){
    // Wallet sign-in: a Dogecoin address opens (or creates) a server account whose permanent
    // withdrawal address is that address. When the owner turns on "Require signed message",
    // the visitor must also prove ownership by signing a one-time message in their wallet.
    const walletAccount=address=>[env.DB.prepare('INSERT INTO accounts(id,email,created_at,wallet) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING').bind('wallet:'+address,address,now,address)];
    const terms=await ledgerTerms(env.DB);
    if(!terms.wallet_login)return reply({error:'Wallet sign-in is turned off. Sign in with email instead.'},403);
    const data=await req.json().catch(()=>({})),ip=req.headers.get('CF-Connecting-IP'),hour=now-3600000;
    if(route==='/api/auth/wallet'){
      const address=String(data.address||'').trim();
      if(!await waAddressHash(address))return reply({error:'Enter a Dogecoin address that starts with D. Multisig addresses (starting with 9 or A) can’t sign messages.'},400);
      const limit=terms.otp_hour*2;
      const recent=(await env.DB.prepare("SELECT COUNT(*) AS n FROM auth_requests WHERE kind='wallet' AND email=? AND at>?").bind(address,hour).first()).n;
      const byIp=ip?(await env.DB.prepare("SELECT COUNT(*) AS n FROM auth_requests WHERE kind='wallet' AND ip=? AND at>?").bind(ip,hour).first()).n:0;
      if(recent>=limit||byIp>=limit*4)return reply({error:'Too many sign-in attempts for this address. Try again later.'},429);
      if(!await turnstilePassed(env,data.turnstile,ip))return botCheckFailed();
      await env.DB.prepare("INSERT INTO auth_requests(kind,email,ip,at) VALUES('wallet',?,?,?)").bind(address,ip,now).run();
      if(!env.core&&!terms.wallet_verify)return startSession('wallet:'+address,terms,walletAccount(address));
      const id=crypto.randomUUID(),nonce=[...crypto.getRandomValues(new Uint8Array(8))].map(b=>b.toString(16).padStart(2,'0')).join('');
      const message='DogeMine sign-in | address '+address+' | site '+url.host+' | nonce '+nonce+' | issued '+new Date(now).toISOString().slice(0,19)+'Z';
      await env.DB.batch([
        env.DB.prepare('INSERT INTO wallet_challenges(id,address,message,created,expires) VALUES(?,?,?,?,?)').bind(id,address,message,now,now+15*60000),
        env.DB.prepare('DELETE FROM wallet_challenges WHERE expires<?').bind(now-86400000)
      ]);
      const existing=await env.DB.prepare('SELECT id FROM accounts WHERE wallet=?').bind(address).first();
      return reply({challenge:{id,message,expires:now+15*60000},existing:Boolean(existing)});
    }
    const challenge=await env.DB.prepare('SELECT * FROM wallet_challenges WHERE id=?').bind(String(data.id||'')).first();
    if(!challenge||challenge.used||challenge.expires<now)return reply({error:'This sign-in message has expired. Start again to get a new one.'},400);
    if(challenge.attempts>=5)return reply({error:'Too many incorrect signatures. Start again to get a new message.'},429);
    await env.DB.prepare('UPDATE wallet_challenges SET attempts=attempts+1 WHERE id=?').bind(challenge.id).run();
    if(String(data.signature||'').length>200||!await verifyDogeSignature(challenge.address,challenge.message,data.signature))
      return reply({error:'That signature doesn’t match. Sign the exact message with the address '+challenge.address+' and paste the signature.'},400);
    const claimed=await env.DB.prepare('UPDATE wallet_challenges SET used=? WHERE id=? AND used IS NULL').bind(now,challenge.id).run();
    if(!(claimed.meta?.changes??1))return reply({error:'This sign-in message was already used.'},400);
    return startSession('wallet:'+challenge.address,terms,walletAccount(challenge.address));
  }
  if(route==='/api/auth/otp'||route==='/api/auth/verify'){
    if(!env.SUPABASE_URL||!env.SUPABASE_PUBLISHABLE_KEY)return reply({error:'Email delivery is awaiting configuration.'},503);
    const data=await req.json().catch(()=>({})),email=String(data.email||'').trim().toLowerCase();
    if(email.length>254||!/^\S+@\S+\.\S+$/.test(email))return reply({error:'Enter a valid email.'},400);
    const verify=route.endsWith('/verify');
    // Rate limits (owner-configurable in Settings): sign-in codes per email per hour, more per network address.
    const terms=await ledgerTerms(env.DB),hour=now-3600000,ip=req.headers.get('CF-Connecting-IP');
    const kind=verify?'verify':'otp',limit=verify?Math.max(10,terms.otp_hour*3):terms.otp_hour;
    const recent=await env.DB.prepare('SELECT COUNT(*) AS n,MIN(at) AS first FROM auth_requests WHERE email=? AND kind=? AND at>?').bind(email,kind,hour).first();
    const byIp=ip?await env.DB.prepare('SELECT COUNT(*) AS n,MIN(at) AS first FROM auth_requests WHERE ip=? AND kind=? AND at>?').bind(ip,kind,hour).first():{n:0};
    if(recent.n>=limit||byIp.n>=limit*4){
      const first=recent.n>=limit?recent.first:byIp.first,wait=Math.max(1,Math.ceil((first+3600000-now)/60000));
      return reply({error:(verify?'Too many code attempts.':'Too many sign-in codes requested.')+' Try again in '+wait+' min.'+(verify?'':' If you already received a code, enter it below.')},429,{'Retry-After':String(wait*60)});
    }
    if(!verify&&!await turnstilePassed(env,data.turnstile,ip))return botCheckFailed();
    await env.DB.prepare('INSERT INTO auth_requests(kind,email,ip,at) VALUES(?,?,?,?)').bind(kind,email,ip,now).run();
    if(verify&&(typeof data.token!=='string'||!/^\d{6,10}$/.test(data.token)))return reply({error:'Enter the complete 6–10 digit sign-in code from your latest DogeMine email.'},400);
    const upstream=await send(new URL('/auth/v1/'+(verify?'verify':'otp'),env.SUPABASE_URL),{
      method:'POST',redirect:'manual',headers:{apikey:env.SUPABASE_PUBLISHABLE_KEY,'Content-Type':'application/json'},
      body:JSON.stringify(verify?{email,token:data.token,type:'email'}:{email,create_user:true})
    });
    if(!upstream.ok){
      const problem=await upstream.json().catch(()=>({}));
      const code=String(problem?.error_code||problem?.code||'');
      console.warn('Auth provider rejected request',verify?'verify':'otp',upstream.status,/^[a-z_]{1,60}$/.test(code)?code:'unknown');
      if(upstream.status===429){
        const retry=upstream.headers.get('Retry-After');
        const wait=retry&&/^\d+$/.test(retry)?' Try again in '+Math.max(1,Math.ceil(Number(retry)/60))+' min.':' Try again later.';
        const message=verify?'Code verification is temporarily limited.':'Email sending is temporarily limited. If you already received a code, enter it below.';
        return reply({error:message+wait},429,retry?{'Retry-After':retry}:{});
      }
      if(code==='email_address_not_authorized')return reply({error:'The email provider restricts delivery to approved addresses. Contact the staging owner.'},403);
      if(upstream.status>=500||upstream.status<400)return reply({error:'The email provider is unavailable. Please try again later.'},503);
      return reply({error:verify?'Invalid or expired code.':'The email provider declined the code request.'},400);
    }
    if(!verify)return reply({sent:true});
    const result=await upstream.json(),user=result.user;
    if(!result.access_token||!user?.id||user.email?.toLowerCase()!==email)return reply({error:'Verification failed.'},401);
    // DogeMine sessions are independent of the provider token and slide forward while in use.
    return startSession(user.id,terms,[env.DB.prepare('INSERT INTO accounts(id,email,created_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET email=excluded.email').bind(user.id,email,now)]);
  }
  const token=(req.headers.get('Cookie')||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1);
  const hash=token&&await digest(token);
  if(route==='/api/auth/logout'){
    if(hash)await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(hash).run();
    return reply({ok:true},200,{'Set-Cookie':cookie('',0)});
  }
  const session=hash&&await env.DB.prepare('SELECT a.id,a.email,a.wallet,a.email_notifications,s.seen FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE token_hash=? AND expires_at>?').bind(hash,now).first();
  let user=session?{id:session.id,email:session.email,wallet:session.wallet||null,emailNotifications:Boolean(session.email_notifications)}:null,refreshed=null;
  if(session&&now-session.seen>=sessionRefresh){
    const ttl=(await ledgerTerms(env.DB)).session_days*86400;
    await env.DB.prepare('UPDATE sessions SET seen=?,expires_at=? WHERE token_hash=?').bind(now,now+ttl*1000,hash).run();
    refreshed=cookie(token,ttl);
  }
  const shared=['/api/mining','/api/admin','/api/support','/api/notifications'].some(p=>route===p||route.startsWith(p+'/'));
  if(!user&&shared&&trustPlatformIdentity(env)){
    const identity=req.headers.get('oai-authenticated-user-id'),email=req.headers.get('oai-authenticated-user-email');
    if(identity&&email){
      user={id:'site-'+identity,email};
      await env.DB.prepare('INSERT INTO accounts(id,email,created_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET email=excluded.email').bind(user.id,email,now).run();
    }
  }
  if(!user)return reply({error:'Sign in with an email code to open your shared account.'},401);
  const withSession=res=>{if(refreshed)res.headers.append('Set-Cookie',refreshed);return res};
  if(route==='/api/mining'||route.startsWith('/api/mining/'))return withSession(await sharedMining(req,env,user,route,now));
  if(route==='/api/admin'||route.startsWith('/api/admin/'))return withSession(await adminApi(req,env,user,route,now));
  if(route==='/api/support'||route.startsWith('/api/support/'))return withSession(await supportApi(req,env,user,route,now));
  if(route==='/api/notifications/read')return withSession(await notificationsRead(req,env,user,now));
  if(route==='/api/notifications/preferences'){
    const on=(await req.json().catch(()=>({}))).email;
    if(typeof on!=='boolean')return reply({error:'Choose on or off.'},400);
    if(user.wallet)return reply({error:'Wallet accounts have no email address.'},400);
    await env.DB.prepare('UPDATE accounts SET email_notifications=? WHERE id=?').bind(on?1:0,user.id).run();
    // Stop anything already queued when someone opts out.
    if(!on)await env.DB.prepare("UPDATE notifications SET email_status='opted-out' WHERE account=? AND email_status IS NULL").bind(user.id).run();
    return withSession(reply({emailNotifications:on}));
  }
  if(route==='/api/auth/sessions'||route==='/api/auth/revoke'||route==='/api/auth/logout-all'){
    const id=h=>h.slice(0,16);
    if(route==='/api/auth/logout-all'){
      await env.DB.prepare('DELETE FROM sessions WHERE account_id=?').bind(user.id).run();
      return reply({ok:true},200,{'Set-Cookie':cookie('',0)});
    }
    if(route==='/api/auth/revoke'){
      const target=String((await req.json().catch(()=>({}))).session||'');
      if(!/^[a-f0-9]{16}$/.test(target)||target===id(hash||''))return reply({error:'Choose another session to sign out.'},400);
      await env.DB.prepare("DELETE FROM sessions WHERE account_id=? AND substr(token_hash,1,16)=?").bind(user.id,target).run();
    }
    const {results}=await env.DB.prepare('SELECT token_hash,created,seen,expires_at,agent FROM sessions WHERE account_id=? AND expires_at>? ORDER BY seen DESC').bind(user.id,now).all();
    return withSession(reply({sessions:results.map(s=>({id:id(s.token_hash),created:s.created,seen:s.seen,expires:s.expires_at,agent:s.agent,current:s.token_hash===hash}))}));
  }
  if(route==='/api/account/export')return withSession(await exportAccount(env,user,now));
  if(route==='/api/account/delete'){
    const data=await req.json().catch(()=>({}));
    if(data.confirm!=='DELETE')return reply({error:'Type DELETE to confirm.'},400);
    const result=await deleteAccount(env,user,now);
    if(result.status!==200)return reply({error:result.error},result.status);
    return reply({deleted:true},200,{'Set-Cookie':cookie('',0)});
  }
  if(route==='/api/account/demo-credit'){
    if(env.core)return reply({error:'Test credits are disabled.'},403);
    await env.DB.prepare('INSERT INTO demo_ledger VALUES(?,?,?,?,?) ON CONFLICT(account_id,reference) DO NOTHING').bind(user.id,'welcome-demo',1000000,'Demo credit',now).run();
  }else if(!isRead)return reply({error:'Unknown operation.'},404);
  const {results}=await env.DB.prepare('SELECT reference,amount_micro,description,created_at FROM demo_ledger WHERE account_id=? ORDER BY created_at DESC').bind(user.id).all();
  return reply({user,transactions:results,balanceMicro:results.reduce((n,x)=>n+x.amount_micro,0)});
}

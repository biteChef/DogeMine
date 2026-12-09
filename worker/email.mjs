// Notification emails. Every in-app notification is also queued for email (notifications.email_status
// IS NULL = waiting). Background jobs deliver the queue through Resend's HTTP API. Sign-in codes are
// NOT sent from here: Supabase Auth sends those through the SMTP server configured in Supabase.
//
// Settings (see docs/email-setup.md):
//   RESEND_API_KEY        secret API key from resend.com (enables delivery)
//   DOGEMINE_EMAIL_FROM   sender, e.g. "DogeMine <notify@mail.example.com>" on a verified domain
//   DOGEMINE_SITE_URL     public address of the site, e.g. https://dogemine.example.com (for links)
// The local dev server passes EMAIL_SENDER (a function) instead, which prints emails to the terminal.

const emailEsc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function emailConfig(env){
  const provider=typeof env.EMAIL_SENDER==='function'?'terminal (local development)':env.RESEND_API_KEY?'Resend':null;
  const from=env.DOGEMINE_EMAIL_FROM||(typeof env.EMAIL_SENDER==='function'?'DogeMine <notify@localhost>':null);
  return {provider,from,livePayments:Boolean(env.core),site:(env.DOGEMINE_SITE_URL||'').replace(/\/+$/,''),configured:Boolean(provider&&from)};
}
export async function sendEmail(env,{to,subject,text,html,key}){
  const cfg=emailConfig(env);
  if(!cfg.configured)return {ok:false,retry:false,error:'Email is not configured'};
  if(typeof env.EMAIL_SENDER==='function')return env.EMAIL_SENDER({from:cfg.from,to,subject,text,html,key});
  try{
    const res=await fetch('https://api.resend.com/emails',{method:'POST',signal:AbortSignal.timeout(10000),
      headers:{Authorization:'Bearer '+env.RESEND_API_KEY,'Content-Type':'application/json',...(key?{'Idempotency-Key':key.slice(0,256)}:{})},
      body:JSON.stringify({from:cfg.from,to:[to],subject,text,html})});
    const body=await res.json().catch(()=>({}));
    if(res.ok)return {ok:true,id:body.id};
    return {ok:false,retry:res.status===429||res.status>=500,error:('Resend '+res.status+': '+(body.message||body.name||'error')).slice(0,300)};
  }catch(e){return {ok:false,retry:true,error:String(e?.message||e).slice(0,300)}}
}
export function renderEmail(cfg,{title,body,link,footer}){
  const url=cfg.site?cfg.site+'/mining-account'+(link||''):'';
  const manage=cfg.site?cfg.site+'/mining-account#account':'';
  const text=[title,'',body,url?'\nOpen DogeMine: '+url:'','\n—',footer||'You get these emails because email notifications are on for your DogeMine account.'+(manage?' Turn them off: '+manage:' Turn them off on the Account page.'),...(cfg.livePayments?[]:['This preview uses simulated balances; no real funds move.'])].join('\n');
  const html='<!doctype html><html><body style="margin:0;background:#f7f3ec;font-family:Arial,Helvetica,sans-serif;color:#30271b">'+
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 12px">'+
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fff;border:1px solid #eadfcd;border-radius:14px"><tr><td style="padding:28px">'+
    '<div style="font-weight:700;font-size:18px;color:#a86a10;margin-bottom:18px">DogeMine</div>'+
    '<h1 style="font-size:22px;margin:0 0 12px">'+emailEsc(title)+'</h1><p style="font-size:15px;line-height:1.55;margin:0 0 22px">'+emailEsc(body)+'</p>'+
    (url?'<a href="'+emailEsc(url)+'" style="display:inline-block;background:#ffc044;color:#30271b;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:10px">Open DogeMine</a>':'')+
    '</td></tr></table><p style="max-width:520px;font-size:12px;line-height:1.5;color:#766c5e;margin:16px auto 0">'+
    emailEsc(footer||'You get these emails because email notifications are on for your DogeMine account.')+(footer?'':manage?' <a href="'+emailEsc(manage)+'" style="color:#766c5e">Turn them off</a>.':' Turn them off on the Account page.')+
    (cfg.livePayments?'':'<br>This preview uses simulated balances; no real funds move.')+'</p></td></tr></table></body></html>';
  return {subject:'DogeMine · '+title,text,html};
}
// Deliver queued notification emails (oldest first). Safe to run repeatedly or concurrently:
// each send carries the notification id as its idempotency key.
export async function deliverNotificationEmails(env,now=Date.now(),limit=50){
  const db=env.DB,q=(sql,...a)=>db.prepare(sql).bind(...a),cfg=emailConfig(env),result={sent:0,failed:0,skipped:0};
  if(!cfg.configured){
    result.skipped=(await q("UPDATE notifications SET email_status='skipped' WHERE email_status IS NULL").run()).meta?.changes??0;
    return {...result,configured:false};
  }
  // Don't send stale news if delivery was down for a long time.
  result.skipped+=(await q("UPDATE notifications SET email_status='expired' WHERE email_status IS NULL AND created<?",now-3*86400000).run()).meta?.changes??0;
  const {results}=await q(`SELECT n.*,a.email,a.wallet,a.email_notifications FROM notifications n JOIN accounts a ON a.id=n.account
    WHERE n.email_status IS NULL ORDER BY n.created LIMIT ?`,limit).all();
  for(const n of results){
    if(n.wallet||!n.email_notifications||!/^\S+@\S+\.\S+$/.test(n.email||'')){
      await q("UPDATE notifications SET email_status=? WHERE id=? AND email_status IS NULL",n.wallet||!n.email?'no-email':'opted-out',n.id).run();result.skipped++;continue;
    }
    const mail=renderEmail(cfg,n),sent=await sendEmail(env,{to:n.email,...mail,key:'notification/'+n.id});
    await q('INSERT INTO email_log(kind,recipient,subject,ok,detail,at) VALUES(?,?,?,?,?,?)',n.kind,n.email,mail.subject,sent.ok?1:0,sent.ok?(sent.id||null):sent.error,now).run();
    if(sent.ok){await q("UPDATE notifications SET email_status='sent',emailed_at=?,email_attempts=email_attempts+1 WHERE id=?",now,n.id).run();result.sent++}
    else{
      await q("UPDATE notifications SET email_attempts=email_attempts+1,email_status=CASE WHEN ? OR email_attempts+1>=5 THEN 'failed' ELSE NULL END WHERE id=?",sent.retry?0:1,n.id).run();
      result.failed++;
    }
  }
  await q('DELETE FROM email_log WHERE at<?',now-30*86400000).run();
  return {...result,configured:true};
}

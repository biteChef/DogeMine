'use strict';
// Sends unexpected browser errors to /api/errors so the owner sees them under System → Errors.
// At most five reports per page load, and nothing personal: just the message, file and stack.
(()=>{
  let sent=0;
  const report=(message,source,stack)=>{
    if(sent>=5||!message)return;sent++;
    try{fetch('/api/errors',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({message:String(message).slice(0,300),source:String(source||'').slice(0,300),stack:String(stack||'').slice(0,2000),page:location.pathname+location.hash.split('/')[0]})}).catch(()=>{})}catch{}
  };
  addEventListener('error',e=>{if(e.message)report(e.message,e.filename+':'+e.lineno+':'+e.colno,e.error?.stack)});
  addEventListener('unhandledrejection',e=>{const r=e.reason;if(r instanceof TypeError&&/fetch|network|load failed/i.test(r.message))return;report(r?.message||String(r),'promise',r?.stack)});
})();

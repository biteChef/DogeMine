import {accountApi,reply} from './accounts.mjs';
import {networkResponse} from './network.mjs';
import {ledgerTerms,pollRates} from './rates.mjs';
import {logError} from './errors.mjs';
// One request handler for every way DogeMine runs (Worker build, local dev server, future Node
// server): routing, security headers on every response, and error logging to error_log.

// Content-Security-Policy: only our own scripts plus Cloudflare Turnstile. Inline style attributes are
// used throughout the UI, so style-src allows them; scripts never run inline.
const appCsp=["default-src 'self'","script-src 'self' https://challenges.cloudflare.com","frame-src https://challenges.cloudflare.com",
  "connect-src 'self'","img-src 'self' data:","style-src 'self' 'unsafe-inline'","font-src 'self'","object-src 'none'",
  "base-uri 'none'","form-action 'self'","frame-ancestors 'none'"].join('; ');
export function withSecurityHeaders(response,request){
  const res=new Response(response.body,response);// copy: headers of fetched/static responses can be immutable
  const h=res.headers;
  h.set('Content-Security-Policy',appCsp);
  h.set('X-Content-Type-Options','nosniff');
  h.set('X-Frame-Options','DENY');
  h.set('Referrer-Policy','strict-origin-when-cross-origin');
  h.set('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  h.set('Cross-Origin-Opener-Policy','same-origin');
  if(new URL(request.url).protocol==='https:')h.set('Strict-Transport-Security','max-age=31536000');
  return res;
}

// Browser error reports (same-origin only, small, and capped so the endpoint can't be used to flood the table).
async function browserError(request,env){
  if(request.method!=='POST'||request.headers.get('Origin')!==new URL(request.url).origin)return reply({error:'Invalid request.'},403);
  const recent=await env.DB.prepare("SELECT COALESCE(SUM(count),0) AS n FROM error_log WHERE source='browser' AND last_at>?").bind(Date.now()-3600000).first();
  if(recent.n>=200)return reply({ok:true});
  const data=await request.json().catch(()=>({}));
  const page=String(data.page||'').replace(/^https?:\/\/[^/]+/,'').split(/[?#]/)[0].slice(0,100);
  await logError(env,'browser',page||null,data.message,[data.source,data.stack].filter(Boolean).join('\n'));
  return reply({ok:true});
}

async function route(request,env,{asset,send}){
  const url=new URL(request.url),pathname=url.pathname;
  if(pathname==='/api/mining-feed'){
    if(!['POST','GET'].includes(request.method))return reply({},405);
    const terms=await ledgerTerms(env.DB);
    if(request.method==='POST')await pollRates(env.DB,terms);
    const rate=await env.DB.prepare('SELECT effective,height,sources,expires FROM mining_rates WHERE rate IS NOT NULL ORDER BY seq DESC LIMIT 1').first();
    return reply({mode:terms.mode,minutes:terms.minutes,rate});
  }
  if(pathname==='/api/network')return networkResponse(request);
  if(pathname==='/api/errors')return browserError(request,env);
  if(pathname.startsWith('/api/'))return accountApi(request,env,send);
  if(pathname==='/account'||pathname==='/account.html')return Response.redirect(new URL('/mining-account',request.url),301);
  const file=await asset(pathname==='/'?'/index.html':pathname==='/mining-account'?'/mining-account.html':pathname);
  if(!file)return new Response('Not found',{status:404,headers:{'Content-Type':'text/plain; charset=utf-8'}});
  return new Response(request.method==='HEAD'?null:file.body,{headers:{'Content-Type':file.type,'Cache-Control':file.cache||'no-cache'}});
}
// asset(pathname) → {type, body, cache?} or null. send: fetch used for the email sign-in provider.
export async function appFetch(request,env,{asset,send=fetch}){
  let response;
  try{response=await route(request,env,{asset,send})}
  catch(error){
    const pathname=new URL(request.url).pathname;
    console.error(error);
    await logError(env,'server',request.method+' '+pathname,error?.message||error,error?.stack);
    response=pathname.startsWith('/api/')?reply({error:'Something went wrong. Please try again.'},500):new Response('Server error',{status:500});
  }
  return withSecurityHeaders(response,request);
}

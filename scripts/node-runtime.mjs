// Shared pieces for running DogeMine on Node.js (the local dev server and the production server):
// the SQLite database with a D1-shaped wrapper, file and S3-compatible backup storage, static files,
// and the bridge between Node's http server and the Fetch-API handler in worker/app.mjs.
import http from 'node:http';
import {readFileSync,existsSync,mkdirSync,statSync} from 'node:fs';
import {readFile,writeFile,mkdir,readdir,rm,rename} from 'node:fs/promises';
import {createHash,createHmac} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');

export function requireNode(command){
  const [major,minor]=process.versions.node.split('.').map(Number);
  if(major<22||major===22&&minor<13){
    console.error(`\n  DogeMine needs Node.js 22.13 or newer (you have ${process.version}).\n  Upgrade with "brew upgrade node" (Homebrew) or the LTS installer from https://nodejs.org, then run "${command}" again.\n`);
    process.exit(1);
  }
}

// ── Database ───────────────────────────────────────────────────────────────
// Opens (or creates) the SQLite file, applies any migrations it hasn't had yet, and returns
// {sql, DB, applied}: `sql` is the raw node:sqlite handle, `DB` mimics Cloudflare D1.
export async function openDatabase(file,{log=console.log,migrate=true}={}){
  const {DatabaseSync}=await import('node:sqlite');
  mkdirSync(path.dirname(file),{recursive:true});
  const sql=new DatabaseSync(file);
  sql.exec('PRAGMA journal_mode=WAL');   // readers don't block the writer; safer on crashes
  sql.exec('PRAGMA busy_timeout=5000');  // wait instead of failing if a backup or CLI holds a lock
  sql.exec('PRAGMA foreign_keys=ON');
  sql.exec('CREATE TABLE IF NOT EXISTS _dev_migrations(tag TEXT PRIMARY KEY, applied INTEGER NOT NULL)');
  const journal=JSON.parse(readFileSync(path.join(root,'drizzle/meta/_journal.json'),'utf8'));
  const applied=[];
  for(const {tag} of journal.entries){
    if(sql.prepare('SELECT 1 FROM _dev_migrations WHERE tag=?').get(tag))continue;
    if(!migrate)throw Error('The database has not had migration '+tag+' yet. Start the server once (it migrates automatically), then try again.');
    sql.exec('BEGIN');
    try{
      sql.exec(readFileSync(path.join(root,'drizzle',tag+'.sql'),'utf8'));
      sql.prepare('INSERT INTO _dev_migrations VALUES(?,?)').run(tag,Date.now());
      sql.exec('COMMIT');applied.push(tag);log('  migrated '+tag);
    }catch(e){sql.exec('ROLLBACK');throw Error('Migration '+tag+' failed: '+e.message)}
  }
  const statement=(q,args)=>{const s=sql.prepare(q);return {
    first:async()=>s.get(...args)??null,
    all:async()=>({results:s.all(...args)}),
    run:async()=>{const r=s.run(...args);return {meta:{changes:Number(r.changes)},changes:Number(r.changes)}},
    _sync:()=>s.run(...args)
  }};
  const DB={
    prepare(q){const bound=statement(q,[]);return {...bound,bind:(...args)=>statement(q,args)}},
    async batch(list){
      sql.exec('BEGIN');
      try{const out=list.map(s=>s._sync());sql.exec('COMMIT');return out}
      catch(e){sql.exec('ROLLBACK');throw e}
    }
  };
  return {sql,DB,applied,schema:journal.entries.at(-1).tag};
}

// ── Backup storage ─────────────────────────────────────────────────────────
// All stores have the same small interface as a Cloudflare R2 binding: put, get, list, delete.
export function folderStore(dir){
  const file=key=>{if(!/^[\w.-]+$/.test(key))throw Error('Invalid backup name');return path.join(dir,key)};
  return {
    async put(key,body){await mkdir(dir,{recursive:true});const f=file(key);await writeFile(f+'.part',body);await rename(f+'.part',f)},
    async get(key){const f=file(key);return existsSync(f)?{text:()=>readFile(f,'utf8')}:null},
    async list({prefix=''}={}){
      if(!existsSync(dir))return {objects:[]};
      return {objects:(await readdir(dir)).filter(k=>k.startsWith(prefix)&&!k.endsWith('.part')).map(k=>{const st=statSync(path.join(dir,k));return {key:k,size:st.size,uploaded:st.mtime}})};
    },
    async delete(key){await rm(file(key),{force:true})}
  };
}

// AWS Signature Version 4 for S3-compatible storage (DigitalOcean Spaces, Cloudflare R2, AWS S3, …).
const sha256=d=>createHash('sha256').update(d).digest('hex');
const hmac=(k,d)=>createHmac('sha256',k).update(d).digest();
const uriEncode=s=>encodeURIComponent(s).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
export function signS3({method,url,headers={},body='',accessKey,secretKey,region,date=new Date()}){
  const u=new URL(url),amzDate=date.toISOString().replace(/[:-]|\.\d{3}/g,''),day=amzDate.slice(0,8);
  const payload=sha256(body);
  const h={host:u.host,'x-amz-content-sha256':payload,'x-amz-date':amzDate};
  for(const [k,v] of Object.entries(headers))h[k.toLowerCase()]=String(v).trim();
  const names=Object.keys(h).sort();
  const canonicalPath=u.pathname.split('/').map(s=>uriEncode(decodeURIComponent(s))).join('/');
  const canonicalQuery=[...u.searchParams].map(([k,v])=>[uriEncode(k),uriEncode(v)]).sort((a,b)=>a[0]===b[0]?(a[1]<b[1]?-1:1):(a[0]<b[0]?-1:1)).map(p=>p.join('=')).join('&');
  const canonical=[method,canonicalPath,canonicalQuery,names.map(n=>n+':'+h[n]+'\n').join(''),names.join(';'),payload].join('\n');
  const scope=day+'/'+region+'/s3/aws4_request';
  const stringToSign=['AWS4-HMAC-SHA256',amzDate,scope,sha256(canonical)].join('\n');
  const key=hmac(hmac(hmac(hmac('AWS4'+secretKey,day),region),'s3'),'aws4_request');
  const signature=createHmac('sha256',key).update(stringToSign).digest('hex');
  delete h.host;// fetch sets Host from the URL
  return {...h,authorization:'AWS4-HMAC-SHA256 Credential='+accessKey+'/'+scope+', SignedHeaders='+names.join(';')+', Signature='+signature};
}
export function s3Store({endpoint,bucket,accessKey,secretKey,region='us-east-1',folder='',pathStyle=false,send=fetch}){
  const base=new URL(endpoint);
  const objectUrl=key=>pathStyle?base.origin+'/'+bucket+'/'+folder+key:base.protocol+'//'+bucket+'.'+base.host+'/'+folder+key;
  const bucketUrl=pathStyle?base.origin+'/'+bucket+'/':base.protocol+'//'+bucket+'.'+base.host+'/';
  const call=async(method,url,{body='',headers={}}={})=>{
    const res=await send(url,{method,body:method==='PUT'?body:undefined,headers:signS3({method,url,headers,body,accessKey,secretKey,region})});
    if(!res.ok&&!(method==='GET'&&res.status===404)){
      const text=await res.text().catch(()=>'');
      throw Error('Backup storage '+method+' failed: HTTP '+res.status+' '+((text.match(/<Code>([^<]+)/)||[])[1]||''));
    }
    return res;
  };
  return {
    async put(key,body){await call('PUT',objectUrl(key),{body,headers:{'content-type':'application/json'}})},
    async get(key){const res=await call('GET',objectUrl(key));return res.status===404?null:{text:()=>res.text()}},
    async list({prefix=''}={}){
      const xml=await (await call('GET',bucketUrl+'?list-type=2&prefix='+uriEncode(folder+prefix))).text();
      const tag=(s,t)=>(s.match(new RegExp('<'+t+'>([^<]*)</'+t+'>'))||[])[1];
      return {objects:[...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map(([,c])=>({key:tag(c,'Key').slice(folder.length),size:Number(tag(c,'Size')),uploaded:new Date(tag(c,'LastModified'))}))};
    },
    async delete(key){await call('DELETE',objectUrl(key))}
  };
}
// Keep a copy on this machine and another off-site: writes go to both, reads prefer the local copy.
export function mirroredStore(local,remote){
  return {
    async put(key,body){await local.put(key,body);await remote.put(key,body)},
    async get(key){return (await local.get(key))||remote.get(key)},
    list:o=>local.list(o),
    async delete(key){await local.delete(key);await remote.delete(key)}
  };
}

// ── Static files from public/ ──────────────────────────────────────────────
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.json':'application/json','.txt':'text/plain; charset=utf-8','.ico':'image/x-icon'};
// Retired browser-local demo files are never served (see scripts/build.mjs).
const retired=new Set(['/app.js','/contracts.js','/experience.js','/console.js','/admin.js','/calculator.js','/signup.js','/shared-account.js','/account.html','/email-auth.json','/wallet-ledger.js']);
export function diskAssets({cache}={}){
  const publicDir=path.join(root,'public');
  return async pathname=>{
    if(retired.has(pathname))return null;
    let decoded;try{decoded=decodeURIComponent(pathname)}catch{return null}
    const file=pathname==='/dogecoin-feed.js'?path.join(root,'worker/network.mjs'):path.join(publicDir,decoded);
    if(!file.startsWith(publicDir+path.sep)&&pathname!=='/dogecoin-feed.js')return null;
    if(!existsSync(file)||!statSync(file).isFile())return null;
    return {type:types[path.extname(file)]||'application/octet-stream',body:await readFile(file),cache:cache?cache(pathname):'no-store'};
  };
}

// ── Node http ⇄ Fetch API ──────────────────────────────────────────────────
// publicOrigin: the address visitors use (e.g. https://dogemine.example.com). Requests are rebuilt on
// that origin, so cookie, origin and HTTPS checks behave exactly as they would at the edge.
// devCookies: over plain http on localhost the __Host- session cookie (Secure-only) is renamed both ways.
// clientIp(req): the visitor address passed to the app as CF-Connecting-IP (rate limits).
export function serveNode(handle,{port,host,publicOrigin,devCookies=false,maxBody=1048576,clientIp,extra,log=()=>{}}){
  const prod='__Host-dm_session',dev='dm_session';
  const server=http.createServer(async(req,res)=>{
    const started=Date.now();
    try{
      if(extra&&await extra(req,res))return;
      const headers=new Headers();
      for(const [k,v] of Object.entries(req.headers))if(v!==undefined)headers.set(k,Array.isArray(v)?v.join(', '):v);
      if(devCookies&&headers.has('cookie'))headers.set('cookie',headers.get('cookie').replace(new RegExp('(^|;\\s*)'+dev+'='),'$1'+prod+'='));
      if(clientIp){const ip=clientIp(req);if(ip)headers.set('cf-connecting-ip',ip);else headers.delete('cf-connecting-ip')}
      let size=0;const chunks=[];
      for await(const c of req){size+=c.length;if(size>maxBody){res.writeHead(413,{'Content-Type':'application/json'});res.end('{"error":"Request too large."}');return}chunks.push(c)}
      const origin=publicOrigin||'http://'+(req.headers.host||'localhost:'+port);
      const request=new Request(origin+req.url,{method:req.method,headers,body:['GET','HEAD'].includes(req.method)?undefined:Buffer.concat(chunks)});
      const response=await handle(request);
      const out={};
      response.headers.forEach((v,k)=>{if(k!=='set-cookie')out[k]=v});
      const cookies=response.headers.getSetCookie().map(c=>devCookies?c.replace(prod+'=',dev+'=').replace(/;\s*Secure/i,''):c);
      if(cookies.length)out['set-cookie']=cookies;
      res.writeHead(response.status,out);
      res.end(req.method==='HEAD'?undefined:Buffer.from(await response.arrayBuffer()));
      log(req,response.status,Date.now()-started);
    }catch(e){
      console.error(new Date().toISOString(),'request failed',req.method,req.url,e);
      if(!res.headersSent){res.writeHead(500,{'Content-Type':'application/json'});res.end('{"error":"Something went wrong. Please try again."}')}else res.destroy();
    }
  });
  server.headersTimeout=20000;server.requestTimeout=30000;server.keepAliveTimeout=65000;
  return new Promise(resolve=>server.listen(port,host,()=>resolve(server)));
}

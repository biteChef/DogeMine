import {mkdir,readFile,readdir,writeFile,copyFile} from 'node:fs/promises';
import path from 'node:path';
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.json':'application/json'};
// The browser-local demo was retired in favour of the shared dashboard. These files are never
// deployed, even if they are still on disk; they are safe to delete.
const retired=new Set(['/app.js','/contracts.js','/experience.js','/console.js','/admin.js','/calculator.js','/signup.js','/shared-account.js','/account.html','/email-auth.json','/wallet-ledger.js']);
const assets={};
async function collect(dir){
  for(const e of await readdir(dir,{withFileTypes:true})){
    const file=path.join(dir,e.name);
    if(e.isDirectory())await collect(file);
    else if(!retired.has('/'+path.relative('public',file)))assets['/'+path.relative('public',file)]=[types[path.extname(file)],(await readFile(file)).toString('base64')];
  }
}
await collect('public');
assets['/dogecoin-feed.js']=['text/javascript',(await readFile('worker/network.mjs')).toString('base64')];
await mkdir('dist/server',{recursive:true});await mkdir('dist/.openai',{recursive:true});
await copyFile('.openai/hosting.json','dist/.openai/hosting.json');
const handler=(await Promise.all(['accounts','network','rates','mining','admin','jobs','wallet-auth','email','errors','privacy','backups','app'].map(name=>readFile('worker/'+name+'.mjs','utf8')))).join('\n').replace(/^import .* from '\.\/.*?';$/gm,'');
await writeFile('dist/server/index.js',handler+'\nconst assets='+JSON.stringify(assets)+';\n'+`
export default {async scheduled(event,env,ctx){ctx.waitUntil(runJobs(env,'schedule'))},async fetch(request,env){
  return appFetch(request,env,{asset:async p=>{const a=assets[p];return Array.isArray(a)?{type:a[0],body:Uint8Array.from(atob(a[1]),c=>c.charCodeAt(0)),cache:p.endsWith('.html')?'no-cache':'public, max-age=300'}:null}});
}};
`);

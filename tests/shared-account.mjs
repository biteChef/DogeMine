import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {accountApi} from '../worker/accounts.mjs';
test('two fresh sessions share one demo ledger and remain isolated from other users',async()=>{
 const sql=new DatabaseSync(':memory:');
 for(const {tag} of JSON.parse(readFileSync('drizzle/meta/_journal.json','utf8')).entries)sql.exec(readFileSync('drizzle/'+tag+'.sql','utf8'));
 const db={prepare(q){return {bind(...args){const s=sql.prepare(q);return {run:()=>s.run(...args),first:()=>s.get(...args),all:()=>({results:s.all(...args)})}}}},batch(statements){sql.exec('BEGIN');try{for(const s of statements)s.run();sql.exec('COMMIT')}catch(e){sql.exec('ROLLBACK');throw e}}};
 const env={DB:db,SUPABASE_URL:'https://provider.example',SUPABASE_PUBLISHABLE_KEY:'test'},codes=new Map();
 const provider=async(url,opts)=>{
  assert.equal(opts.redirect,'manual');
  const {email,token}=JSON.parse(opts.body);
  if(url.pathname.endsWith('/otp')){codes.set(email,email.startsWith('b@')?'01234567':'123456');return Response.json({})}
  if(!codes.has(email)||codes.get(email)!==token)return Response.json({}, {status:400});
  codes.delete(email);return Response.json({access_token:'mock',expires_in:3600,user:{email,id:'uid-'+email}});
 };
 const api=(path,body,session='')=>accountApi(new Request('https://site.test/api/'+path,{method:body?'POST':'GET',headers:{Origin:'https://site.test',Cookie:session},body:body&&JSON.stringify(body)}),env,provider);
 const login=async email=>{
  await api('auth/otp',{email});
  assert.equal((await api('auth/verify',{email,token:'000000'})).status,400);
  const short=await api('auth/verify',{email,token:'0123'});
  assert.match((await short.json()).error,/6–10 digit/);
  const token=email.startsWith('b@')?'01234567':'123456';
  const verified=await api('auth/verify',{email,token});
  assert.equal(verified.status,200);
  assert.equal((await api('auth/verify',{email,token})).status,400);
  return verified.headers.get('Set-Cookie').split(';')[0];
 };
 const a=await login('a@example.com'),b=await login('a@example.com');
 assert.notEqual(a,b);await api('account/demo-credit',{},a);await api('account/demo-credit',{},b);
 const view=await (await api('account',null,b)).json();
 assert.equal(view.balanceMicro,1000000);assert.equal(view.transactions.length,1);
 assert.equal((await (await api('account',null,await login('b@example.com'))).json()).balanceMicro,0);
 await api('auth/logout',{},a);assert.equal((await api('account',null,a)).status,401);
 assert.equal((await api('account',null,b)).status,200);
 sql.exec('UPDATE sessions SET expires_at=0');assert.equal((await api('account',null,b)).status,401);
});

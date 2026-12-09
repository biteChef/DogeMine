import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import crypto from 'node:crypto';
import {accountApi} from '../worker/accounts.mjs';
import {verifyDogeSignature,waRipemd160} from '../worker/wallet-auth.mjs';

// A real Dogecoin key pair and Dogecoin Core-style message signing, built on Node's OpenSSL.
const sha=b=>crypto.createHash('sha256').update(b).digest();
const b58='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const base58=b=>{let n=BigInt('0x'+b.toString('hex')),s='';while(n>0n){s=b58[Number(n%58n)]+s;n/=58n}return s};
function wallet(compressed=true){
  const {privateKey,publicKey}=crypto.generateKeyPairSync('ec',{namedCurve:'secp256k1'});
  const raw=publicKey.export({format:'der',type:'spki'}).subarray(-65);
  const pub=compressed?Buffer.concat([Buffer.from([raw[64]&1?3:2]),raw.subarray(1,33)]):raw;
  const payload=Buffer.concat([Buffer.from([0x1e]),crypto.createHash('ripemd160').update(sha(pub)).digest()]);
  const address=base58(Buffer.concat([payload,sha(sha(payload)).subarray(0,4)]));
  const sign=async message=>{
    const m=Buffer.from(message),prefixed=Buffer.concat([Buffer.from([25]),Buffer.from('Dogecoin Signed Message:\n'),Buffer.from(m.length<253?[m.length]:[253,m.length&255,m.length>>8]),m]);
    const rs=crypto.sign('sha256',sha(prefixed),{key:privateKey,dsaEncoding:'ieee-p1363'});
    for(let recid=0;recid<4;recid++){const sig=Buffer.concat([Buffer.from([27+recid+(compressed?4:0)]),rs]).toString('base64');if(await verifyDogeSignature(address,message,sig))return sig}
    throw Error('could not sign');
  };
  return {address,sign};
}

function setup(){
  const sql=new DatabaseSync(':memory:');
  for(const {tag} of JSON.parse(readFileSync('drizzle/meta/_journal.json','utf8')).entries)sql.exec(readFileSync('drizzle/'+tag+'.sql','utf8'));
  const DB={prepare(q){return {bind(...args){const s=sql.prepare(q);return {run:()=>{const r=s.run(...args);return {meta:{changes:Number(r.changes)}}},first:()=>s.get(...args),all:()=>({results:s.all(...args)})}}}},batch(ops){sql.exec('BEGIN');try{for(const op of ops)op.run();sql.exec('COMMIT')}catch(e){sql.exec('ROLLBACK');throw e}}};
  const env={DB,SUPABASE_URL:'https://provider.example',SUPABASE_PUBLISHABLE_KEY:'test',DOGEMINE_OWNER_EMAIL:'owner@example.test'};
  const provider=async(url,opts)=>{const {email}=JSON.parse(opts.body);return url.pathname.endsWith('/otp')?Response.json({}):Response.json({access_token:'t',expires_in:3600,user:{email,id:'uid-'+email}})};
  const api=(path,body,cookie='')=>accountApi(new Request('https://site.test/api/'+path,{method:body?'POST':'GET',headers:{Origin:'https://site.test',Cookie:cookie},body:body&&JSON.stringify(body)}),env,provider);
  const json=async(...a)=>(await api(...a)).json();
  const emailLogin=async email=>{await api('auth/otp',{email});return (await api('auth/verify',{email,token:'123456'})).headers.get('Set-Cookie').split(';')[0]};
  const walletLogin=async w=>{const r=await api('auth/wallet',{address:w.address});const b=await r.clone().json();
    if(!b.challenge){assert.equal(r.status,200);return r.headers.get('Set-Cookie').split(';')[0]}
    const v=await api('auth/wallet/verify',{id:b.challenge.id,signature:await w.sign(b.challenge.message)});assert.equal(v.status,200);return v.headers.get('Set-Cookie').split(';')[0]};
  const requireSignature=async(on=1)=>{const owner=await emailLogin('owner@example.test'),t=(await json('mining',null,owner)).terms;
    assert.equal((await api('mining/settings',{id:crypto.randomUUID(),revision:t.revision,mode:'fixed',minutes:20,price:1000000,days:365,daily:2850,commission:500,credit:60,wallet_verify:on},owner)).status,200)};
  return {sql,api,json,emailLogin,walletLogin,requireSignature};
}
const uuid=()=>crypto.randomUUID();

test('signature verification matches OpenSSL keys and rejects tampering',async()=>{
  for(const s of ['','abc','message digest'])assert.equal(Buffer.from(waRipemd160(Buffer.from(s))).toString('hex'),crypto.createHash('ripemd160').update(s).digest('hex'));
  for(const compressed of [true,false]){
    const w=wallet(compressed),other=wallet(),msg='DogeMine sign-in | test';
    const sig=await w.sign(msg);
    assert.equal(await verifyDogeSignature(w.address,msg,sig),true);
    assert.equal(await verifyDogeSignature(w.address,msg+' ',sig),false,'different message');
    assert.equal(await verifyDogeSignature(other.address,msg,sig),false,'different address');
    assert.equal(await verifyDogeSignature(w.address,msg,'not base64!'),false);
  }
});

test('by default a Dogecoin address alone opens a server account',async()=>{
  const {api,json,sql}=setup(),w=wallet();
  assert.equal((await json('public')).walletVerify,false);
  assert.equal((await api('auth/wallet',{address:'9xyz'})).status,400);
  const r=await api('auth/wallet',{address:w.address});assert.equal(r.status,200);assert.match(r.headers.get('Set-Cookie'),/Max-Age=2592000/);
  const cookie=r.headers.get('Set-Cookie').split(';')[0];
  assert.deepEqual((await json('mining',null,cookie)).user,{id:'wallet:'+w.address,email:w.address,wallet:w.address,emailNotifications:true});
  await api('mining/deposit',{id:crypto.randomUUID(),amount:'5'},cookie);
  const again=(await api('auth/wallet',{address:w.address})).headers.get('Set-Cookie').split(';')[0];
  assert.equal((await json('mining',null,again)).deposits.length,1,'the same address reaches the same account');
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM accounts WHERE wallet=?').get(w.address).n,1);
});

test('with "require signed message" on, a valid signature is needed',async()=>{
  const {api,json,sql,walletLogin,requireSignature}=setup(),w=wallet();
  await requireSignature();assert.equal((await json('public')).walletVerify,true);
  assert.equal((await api('auth/wallet',{address:'9xyz'})).status,400);
  assert.equal((await api('auth/wallet',{address:w.address})).headers.get('Set-Cookie'),null,'no session without a signature');
  const c=(await json('auth/wallet',{address:w.address})).challenge;
  assert.match(c.message,new RegExp('address '+w.address+' \\| site site.test \\| nonce [0-9a-f]{16}'));
  assert.equal((await api('auth/wallet/verify',{id:c.id,signature:await wallet().sign(c.message)})).status,400,'someone else’s signature');
  assert.equal((await api('auth/wallet/verify',{id:c.id,signature:await w.sign('another message')})).status,400,'wrong message');
  const ok=await api('auth/wallet/verify',{id:c.id,signature:await w.sign(c.message)});
  assert.equal(ok.status,200);assert.match(ok.headers.get('Set-Cookie'),/Max-Age=2592000/);
  assert.equal((await api('auth/wallet/verify',{id:c.id,signature:await w.sign(c.message)})).status,400,'messages are single-use');
  const cookie=ok.headers.get('Set-Cookie').split(';')[0],me=await json('mining',null,cookie);
  assert.deepEqual(me.user,{id:'wallet:'+w.address,email:w.address,wallet:w.address,emailNotifications:true});
  // Signing in again reaches the same account and its data
  await api('mining/deposit',{id:uuid(),amount:'5'},cookie);
  const again=await walletLogin(w);
  assert.equal((await json('mining',null,again)).deposits.length,1);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM accounts WHERE wallet=?").get(w.address).n,1);
  assert.equal((await json('auth/wallet',{address:w.address})).existing,true);
  await requireSignature(0);assert.equal((await api('auth/wallet',{address:w.address})).status,200,'switching it off signs in directly again');
});

test('a challenge allows five wrong signatures and expires',async()=>{
  const {api,json,sql,requireSignature}=setup(),w=wallet();await requireSignature();
  const c=(await json('auth/wallet',{address:w.address})).challenge,bad=await wallet().sign(c.message);
  for(let i=0;i<5;i++)assert.equal((await api('auth/wallet/verify',{id:c.id,signature:bad})).status,400);
  assert.equal((await api('auth/wallet/verify',{id:c.id,signature:await w.sign(c.message)})).status,429);
  const d=(await json('auth/wallet',{address:w.address})).challenge;
  sql.prepare('UPDATE wallet_challenges SET expires=1 WHERE id=?').run(d.id);
  assert.equal((await api('auth/wallet/verify',{id:d.id,signature:await w.sign(d.message)})).status,400);
  for(let i=0;i<8;i++)await api('auth/wallet',{address:w.address});
  assert.equal((await api('auth/wallet',{address:w.address})).status,429,'challenge requests are rate limited');
});

test('the sign-in address is the permanent withdrawal address',async()=>{
  const {api,json,sql,walletLogin,emailLogin}=setup(),w=wallet(),other=wallet();
  const cookie=await walletLogin(w),owner=await emailLogin('owner@example.test');
  await api('admin/adjust',{id:uuid(),account:'wallet:'+w.address,amount:'10',reason:'test funds'},owner);
  const elsewhere=await api('mining/withdraw',{id:uuid(),amount:'1',address:other.address},cookie);
  assert.equal(elsewhere.status,400);assert.match((await elsewhere.json()).error,/only withdraw to their sign-in address/);
  assert.equal((await api('mining/withdraw',{id:uuid(),amount:'1'},cookie)).status,200,'no address needed');
  assert.equal((await api('mining/withdraw',{id:uuid(),amount:'1',address:w.address},cookie)).status,200);
  assert.deepEqual((await json('mining',null,cookie)).withdrawals.map(x=>x.address),[w.address,w.address]);
  // The database itself refuses any change, even outside the API
  assert.throws(()=>sql.prepare('UPDATE accounts SET wallet=? WHERE id=?').run(other.address,'wallet:'+w.address),/permanent/);
  assert.throws(()=>sql.prepare("INSERT INTO mining_withdrawals(id,owner,amount,address,created) VALUES('x',?,1,?,0)").run('wallet:'+w.address,other.address),/only to their sign-in address/);
  // Email accounts still choose their own address
  const a=await emailLogin('a@example.test');
  await api('admin/adjust',{id:uuid(),account:'uid-a@example.test',amount:'10',reason:'test funds'},owner);
  assert.equal((await api('mining/withdraw',{id:uuid(),amount:'1',address:other.address},a)).status,200);
  const view=await json('admin?view=accounts&q='+w.address.slice(0,10),null,owner);assert.equal(view.rows.find(x=>x.id==='wallet:'+w.address).wallet,w.address);
});

test('turning wallet sign-in off blocks new wallet sign-ins only',async()=>{
  const {api,json,walletLogin,emailLogin}=setup(),w=wallet();
  const cookie=await walletLogin(w),owner=await emailLogin('owner@example.test');
  const t=(await json('mining',null,owner)).terms;
  await api('mining/settings',{id:uuid(),revision:t.revision,mode:'fixed',minutes:20,price:1000000,days:365,daily:2850,commission:500,credit:60,wallet_login:0},owner);
  assert.equal((await json('public')).walletLogin,false);
  assert.equal((await api('auth/wallet',{address:w.address})).status,403);
  assert.equal((await api('mining',null,cookie)).status,200,'existing wallet sessions keep working');
});

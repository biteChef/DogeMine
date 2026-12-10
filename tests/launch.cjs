// Landing page tests (the browser-local demo these tests used to cover was retired).
// Run from the repository root: node --test tests/launch.cjs
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const retired=['app.js','contracts.js','experience.js','console.js','admin.js','calculator.js','signup.js','shared-account.js','account.html','email-auth.json','wallet-ledger.js'];

function landing({search='',hash='',fetchImpl,social={},livePayments=false,walletLogin=false,walletVerify=false}={}){
  const store=new Map(),calls={replace:null,assign:null};
  const base=fetchImpl||(async()=>({ok:false,json:async()=>({})}));
  const doFetch=async(url,opts)=>url==='/api/public'?{ok:true,json:async()=>({social,livePayments,walletLogin,walletVerify})}:base(url,opts);
  const app={innerHTML:'',addEventListener(){}};
  const location={search,hash,replace:u=>calls.replace=u,assign:u=>calls.assign=u};
  const context=vm.createContext({
    document:{getElementById:id=>id==='app'?app:null,querySelector:()=>null},
    window:{addEventListener(){},scrollTo(){}},location,URLSearchParams,requestAnimationFrame(){},
    localStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)},
    fetch:doFetch,Error,Object,String,JSON,crypto:require('node:crypto').webcrypto,BigInt,Uint8Array
  });
  vm.runInContext(fs.readFileSync('public/social-links.js','utf8'),context);
  vm.runInContext(fs.readFileSync('public/landing.js','utf8'),context);
  return {app,calls,store,run:code=>vm.runInContext(code,context)};
}

const settle=()=>new Promise(r=>setImmediate(r));
test('the landing page loads only current scripts and offers email sign-in',async()=>{
  const html=fs.readFileSync('public/index.html','utf8');
  for(const src of html.match(/src="[^"]+"/g).map(s=>s.slice(5,-1).replace(/^\//,''))){
    assert.ok(!retired.includes(src),src+' is retired');assert.ok(fs.existsSync('public/'+src),src+' exists');
  }
  const {app}=landing();
  assert.match(app.innerHTML,/signin-loading/,'waits for the sign-in options instead of flashing the wrong form');
  await settle();
  assert.match(app.innerHTML,/id="identifier" type="email"/);
  assert.doesNotMatch(app.innerHTML,/already have a code/i);
  assert.doesNotMatch(app.innerHTML,/Doge wallet/,'no wallet option unless the owner turns it on');
  assert.match(app.innerHTML,/simulated DOGE/);
  assert.ok(app.innerHTML.includes('© '+new Date().getUTCFullYear()+' DogeMine.'));
  assert.doesNotMatch(app.innerHTML,/aria-label="DogeMine social media"/);
  const configured=landing({social:{telegram:'https://t.me/testchannel'}});
  await settle();
  assert.match(configured.app.innerHTML,/href="https:\/\/t\.me\/testchannel"/);
  for(const file of fs.readdirSync('public').filter(f=>f.endsWith('.js')||f.endsWith('.html'))){
    if(retired.includes(file))continue;
    const text=fs.readFileSync('public/'+file,'utf8');
    for(const old of retired)assert.ok(!text.includes('src="/'+old+'"')&&!text.includes('src="'+old+'"'),file+' still loads '+old);
  }
});

test('old demo links open the shared dashboard and referral links are remembered',()=>{
  assert.equal(landing({search:'?demo=1',hash:'#overview'}).calls.replace,'/mining-account#overview');
  assert.equal(landing({hash:'#wallet'}).calls.replace,'/mining-account#wallet');
  assert.equal(landing({hash:'#faq'}).calls.replace,null,'public sections stay on the landing page');
  const {store,calls}=landing({search:'?ref=uid-123'});
  assert.equal(store.get('dm-shared-ref'),'uid-123');assert.equal(calls.replace,null);
});

test('email sign-in opens the dashboard only after the code is verified',async()=>{
  const requests=[];let verifyOk=false;
  const fetchImpl=async(url,opts)=>{
    if(url==='/api/account')return {ok:false,json:async()=>({})};
    requests.push([url,JSON.parse(opts.body)]);
    if(url.endsWith('/verify')&&!verifyOk)return {ok:false,status:400,json:async()=>({error:'Invalid or expired code.'})};
    return {ok:true,json:async()=>(url.endsWith('/verify')?{verified:true}:{sent:true})};
  };
  const t=landing({fetchImpl});await settle();
  t.run(`var field={value:'Tester@Example.com ',reportValidity:()=>true},btn={disabled:false},err={textContent:''},
    form={dataset:{},isConnected:true,querySelector:k=>({'#identifier':field,'.gold':btn,'#entry-error':err}[k])};`);
  await t.run('emailStep(form)');
  assert.deepEqual(requests[0],['/api/auth/otp',{email:'tester@example.com'}]);
  // The email field is replaced by the code field and a "Verify code" button
  assert.equal(t.run('emailSent'),'tester@example.com');
  assert.match(t.app.innerHTML,/id="email-code"/);assert.doesNotMatch(t.app.innerHTML,/id="identifier"/);
  assert.match(t.app.innerHTML,/>Verify code</);assert.match(t.app.innerHTML,/sent a code to <b>tester@example\.com/);
  t.run(`var code={value:'12',focus(){}},form2={dataset:{},isConnected:true,querySelector:k=>({'#email-code':code,'.gold':btn,'#entry-error':err}[k])};`);
  await t.run('emailStep(form2)');
  assert.match(t.run('err.textContent'),/complete 6–10 digit/);assert.equal(requests.length,1);
  t.run("code.value=' 123456 '");await t.run('emailStep(form2)');
  assert.equal(t.calls.assign,null);assert.equal(t.run('err.textContent'),'Invalid or expired code.');
  verifyOk=true;await t.run('emailStep(form2)');
  assert.deepEqual(requests.at(-1),['/api/auth/verify',{email:'tester@example.com',token:'123456'}]);
  assert.equal(t.calls.assign,'/mining-account');
  // "Use a different email" goes back to the email field, keeping what was typed
  t.run('resetEmailStep()');
  assert.match(t.app.innerHTML,/id="identifier"[^>]*value="tester@example\.com"/);
});

test('too many code requests still lets the person enter the code they already have',async()=>{
  const fetchImpl=async url=>url==='/api/account'?{ok:false,json:async()=>({})}:{ok:false,status:429,json:async()=>({error:'Too many sign-in codes requested.'})};
  const t=landing({fetchImpl});await settle();
  t.run(`var field={value:'a@example.com',reportValidity:()=>true},btn={disabled:false},err={textContent:''},
    form={dataset:{},isConnected:true,querySelector:k=>({'#identifier':field,'.gold':btn,'#entry-error':err}[k])};`);
  await t.run('emailStep(form)');
  assert.equal(t.run('emailSent'),'a@example.com');assert.match(t.app.innerHTML,/id="email-code"/);
});

test('wallet sign-in opens a server account with a permanent address, signing only if required',async()=>{
  const addr='DDogepartyxxxxxxxxxxxxxxxxxxw1dfzr',posts=[];
  const fetchImpl=async(url,opts)=>{if(url==='/api/account')return {ok:false,json:async()=>({})};posts.push([url,JSON.parse(opts.body)]);
    return {ok:true,json:async()=>(url.endsWith('/wallet')&&verifyOn?{challenge:{id:'c1',message:'DogeMine sign-in | address '+addr}}:{verified:true})}};
  let verifyOn=false;
  const t=landing({walletLogin:true,fetchImpl});await new Promise(r=>setImmediate(r));
  assert.match(t.app.innerHTML,/data-method="wallet"[^]*data-method="email"/,'Doge wallet is the first tab');
  assert.match(t.app.innerHTML,/id="wallet-address"/,'and is selected by default');
  assert.doesNotMatch(t.app.innerHTML,/type="checkbox"/,'no confirmation checkbox');assert.match(t.app.innerHTML,/permanent withdrawal address/);
  assert.match(t.app.innerHTML,/wallet sign-in\?/i);
  t.run(`var werr={textContent:''},wbtn={disabled:false},wfield={value:'',focus(){}},
    wform={id:'wallet-entry',dataset:{},querySelector:k=>({'#wallet-address':wfield,'#wallet-error':werr,'.gold':wbtn}[k])};`);
  t.run("wfield.value='"+addr.slice(0,-1)+"s'");await t.run('walletStep(wform)');
  assert.match(t.run('werr.textContent'),/valid Dogecoin address/);
  assert.equal(posts.length,0);
  t.run("wfield.value=' "+addr+" '");await t.run('walletStep(wform)');
  assert.deepEqual(posts[0],['/api/auth/wallet',{address:addr}]);assert.equal(t.calls.assign,'/mining-account','signed in without verification');
  // With "require signed message" on, the signing step appears and the signature is sent
  t.run("method='wallet'");verifyOn=true;t.calls.assign=null;await t.run('walletStep(wform)');
  assert.equal(t.calls.assign,null);assert.match(t.app.innerHTML,/wallet-signature/);assert.match(t.app.innerHTML,/DogeMine sign-in \| address/);
  t.run(`var sig={value:' H1abc= '},sform={id:'wallet-sign',dataset:{},querySelector:k=>({'#wallet-signature':sig,'#wallet-error':werr,'.gold':wbtn}[k])};`);
  await t.run('walletStep(sform)');
  assert.deepEqual(posts.at(-1),['/api/auth/wallet/verify',{id:'c1',signature:'H1abc='}]);assert.equal(t.calls.assign,'/mining-account');
});

test('live landing and terms pages show production payment labels',async()=>{
  for(const hash of ['#home','#terms','#privacy']){
    const {app}=landing({hash,livePayments:true});
    assert.doesNotMatch(app.innerHTML,/demo|simulated/i);
    await settle();
    assert.match(app.innerHTML,/Dogecoin mainnet payments/);
    assert.doesNotMatch(app.innerHTML,/demo|simulated/i);
  }
});

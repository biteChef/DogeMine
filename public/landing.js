'use strict';
// Public landing page: marketing sections, blog and email sign-in for the shared dashboard.
// (Replaces the retired browser-local demo: app.js, contracts.js, experience.js, console.js,
// admin.js, calculator.js, signup.js, shared-account.js and account.html.)
const app=document.getElementById('app');
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icon=n=>'<img class="ico" src="/assets/icons/'+n+'.svg" alt="">';
const logo='<img class="logo" src="/assets/brand/dogemine-wordmark.svg" alt="DogeMine home">';
const publicRoutes=['home','how','features','faq','blog','privacy','terms'];

// Old local-demo links (?demo=1, #overview, #wallet …) now open the shared dashboard.
(()=>{
  const params=new URLSearchParams(location.search),route=location.hash.slice(1).split('/')[0].toLowerCase();
  const ref=params.get('ref');
  try{if(ref)localStorage.setItem('dm-shared-ref',ref)}catch{}
  if(params.has('demo')||(route&&!publicRoutes.includes(route)))location.replace('/mining-account'+(route&&!publicRoutes.includes(route)?'#'+location.hash.slice(1):''));
})();

let signedIn=null;// {email} once we know the visitor already has a session
let publicLoaded=false,walletLogin=false,walletVerify=false,method='wallet',emailSent=null,lastEmail='';// wallet sign-in, when the owner has it switched on
let walletChallenge=null;// {address,id,message} while a signed message is required
let publicInfo={};// operator, contact and Turnstile settings from /api/public
// Cloudflare Turnstile bot check: loaded only when the owner configured it; usually invisible.
let tsKey=null,tsToken=null,tsWidget=null;
function loadTurnstile(key){
  tsKey=key;if(window.turnstile)return mountTurnstile();
  const s=document.createElement('script');s.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';s.async=true;s.onload=mountTurnstile;document.head.append(s);
}
function mountTurnstile(){
  const box=document.querySelector('[data-turnstile]');
  if(!tsKey||!window.turnstile||!box)return;
  if(tsWidget!==null){try{window.turnstile.remove(tsWidget)}catch{}}
  tsToken=null;
  tsWidget=window.turnstile.render(box,{sitekey:tsKey,appearance:'interaction-only',callback:t=>{tsToken=t},'expired-callback':()=>{tsToken=null},'error-callback':()=>{tsToken=null}});
}
function resetTurnstile(){tsToken=null;if(tsWidget!==null&&window.turnstile){try{window.turnstile.reset(tsWidget)}catch{}}}
const needsBotCheck=()=>tsKey&&!tsToken;
fetch('/api/account',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(d=>{if(d?.user){signedIn=d.user;render()}}).catch(()=>{});
fetch('/api/public',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(d=>{publicLoaded=true;if(!d)return render();publicInfo=d;if(d.turnstileSiteKey)loadTurnstile(d.turnstileSiteKey);if(d.walletLogin){walletLogin=true;walletVerify=Boolean(d.walletVerify)}render()}).catch(()=>{publicLoaded=true;render()});

function header(){
  return '<a class="skip" href="#content" data-skip>Skip to main content</a>'+'<header class="top"><div class="wrap nav"><a href="#home" aria-label="DogeMine home">'+logo+'</a><nav class="links" aria-label="Main" id="site-links">'+[['How it works','how'],['Features','features'],['FAQ','faq'],['Blog','blog']].map(([l,h])=>'<a href="#'+h+'">'+l+'</a>').join('')+
    '</nav><a class="btn" href="/mining-account">'+(signedIn?'Open dashboard':'Dashboard')+'</a><button class="publicmenu" data-action="menu" aria-label="Toggle navigation" aria-controls="site-links">'+icon('menu')+'</button></div></header>';
}
function footer(){
  return '<footer class="foot"><div class="wrap"><b>DogeMine</b><span>'+(publicInfo.livePayments?'Dogecoin mainnet payments':'Payments simulated · no real funds')+'</span><nav class="foot-links" aria-label="Legal"><a href="#privacy">Privacy</a><a href="#terms">Terms</a><a href="/mining-account#help">Help</a></nav>'+socialFooter(publicInfo.social)+'</div></footer>';
}
function signIn(){
  if(signedIn)return '<div class="panel signed-in"><p>Signed in as <b>'+esc(signedIn.email)+'</b></p><a class="btn gold" href="/mining-account">Open your dashboard →</a></div>';
  // Wait for the sign-in options so the form doesn't jump from email to wallet.
  if(!publicLoaded)return '<div class="signin-loading" aria-busy="true" aria-label="Loading sign-in"></div>';
  const tabs=walletLogin?'<div class="tabs signup-method" role="group" aria-label="Sign-in method">'+[['wallet','Doge wallet'],['email','Email']].map(([k,l])=>'<button type="button" data-method="'+k+'" aria-pressed="'+(method===k)+'" class="'+(method===k?'sel':'')+'">'+l+'</button>').join('')+'</div>':'';
  if(walletLogin&&method==='wallet'&&walletChallenge)return '<form id="wallet-sign">'+tabs+'<p class="helptext">Prove you own <b>'+esc(walletChallenge.address)+'</b>: in your Dogecoin wallet choose <b>Sign message</b> (Dogecoin Core: File → Sign message…), pick this address, paste the message below exactly, then paste the signature here.</p>'+
    '<label for="wallet-message">Message to sign</label><div class="row"><textarea id="wallet-message" readonly rows="4">'+esc(walletChallenge.message)+'</textarea><button type="button" data-copy-message>Copy</button></div>'+
    '<label for="wallet-signature">Signature</label><textarea id="wallet-signature" required rows="2" maxlength="200" spellcheck="false" placeholder="Paste the signature from your wallet"></textarea>'+
    '<div class="row" style="margin-top:10px"><button class="gold">Verify and sign in</button><button type="button" data-wallet-restart>Use another address</button></div><p id="wallet-error" class="error" role="alert"></p>'+
    '<small class="entry-note">Signing proves ownership only. It never sends coins or authorises a payment.</small></form>';
  if(walletLogin&&method==='wallet')return '<form id="wallet-entry">'+tabs+'<label for="wallet-address">Dogecoin wallet address</label><div class="row"><input id="wallet-address" maxlength="34" required autocomplete="off" spellcheck="false" placeholder="Enter your DOGE address (starts with D)" aria-describedby="wallet-error"><button class="gold">Continue</button></div>'+
    '<div data-turnstile class="turnstile-box"></div><p id="wallet-error" class="error" role="alert"></p>'+
    '<small class="entry-note">This address becomes your permanent withdrawal address and can’t be changed. '+(walletVerify?'You’ll sign a short message in your wallet to prove you own it.':'No email or password needed. Use the same address to sign in again on any device.')+'</small></form>';
  // Step 2: the email field is replaced by the code field once a code has been sent.
  if(emailSent)return '<form id="entry" data-step="code">'+tabs+'<label for="email-code">Sign-in code</label><div class="row"><input id="email-code" required inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6,10}" maxlength="10" placeholder="6–10 digit code" aria-describedby="code-sent entry-error"><button class="gold">Verify code</button></div>'+
    '<p id="entry-error" class="error" role="alert"></p><small class="entry-note" id="code-sent">We sent a code to <b>'+esc(emailSent)+'</b>. It can take a minute to arrive; check your spam folder too.</small>'+
    '<button type="button" class="linkish" data-email-restart>Use a different email or send a new code</button></form>';
  return '<form id="entry">'+tabs+'<label for="identifier">Email address</label><div class="row"><input id="identifier" type="email" maxlength="254" required autocomplete="email" placeholder="you@example.com" value="'+esc(lastEmail)+'" aria-describedby="entry-error"><button class="gold">Send code</button></div>'+
    '<div data-turnstile class="turnstile-box"></div><p id="entry-error" class="error" role="alert"></p>'+
    '<small class="entry-note">We email you a sign-in code. No password needed.</small></form>';
}
const features=[
  ['mining','Live mining dashboard','Watch your balance grow in real time, track hashrate, daily output and every contract.'],
  ['wallet','Wallet & withdrawals','Request deposits, buy hashpower and withdraw to a Dogecoin address after review.'],
  ['referral','Referral program','Share your link and earn a commission when people you invite buy hashpower.'],
  ['help','Support & notifications','Get notified about confirmations and payouts, and reach support from your dashboard.']
];
const faq=()=>[
  ['How does DogeMine work?','Sign in with your email to open your dashboard. Deposits buy hashpower for a fixed term, contracts earn DOGE while they run, and you can withdraw your balance.'],
  ['Is this real Dogecoin?',publicInfo.livePayments?'Yes. Send DOGE only to the deposit address in your dashboard. Approved withdrawals are broadcast to Dogecoin mainnet.':'This instance simulates balances and payments. No funds are transferred. Never send real coins.'],
  ['How are mining rewards calculated?','Each contract earns its hashrate times the daily rate for the time it is active. Your balance updates live, and earnings are added to your transaction history on a regular schedule.'],
  ['How do deposits and withdrawals work?','A confirmed deposit starts mining. A withdrawal reserves the amount until it is reviewed; declined requests return the amount to your balance.'],
  ['How do referrals work?','Copy your referral link from the dashboard. When someone signs in through it, you earn a commission on their confirmed hashpower purchases.']
];
const walletFaq=['What is wallet sign-in?','Enter a Dogecoin address instead of an email to open your account. That address becomes your permanent withdrawal address: every payout goes there and it can’t be changed. Sign in again with the same address from any device to reach the same account.'];
function home(){
  return header()+'<main id="content" tabindex="-1"><section class="hero"><div class="wrap herogrid"><div><h1>Dogecoin<br><span>cloud mining</span></h1><p>Track your mining activity and manage your DOGE in one place.</p>'+(new URLSearchParams(location.search).has('deleted')?'<p class="notice-ok" role="status">Your account and its data have been deleted.</p>':'')+signIn()+
    '<div class="live-preview"><i></i> '+(publicInfo.livePayments?'Dogecoin mainnet':'Preview · simulated DOGE')+'</div></div><img src="/assets/hero.webp" alt="Shiba Inu with a gold Dogecoin and a graphite mining rig"></div></section>'+
    '<section class="wrap section" id="how"><h2>How it works</h2><div class="steps">'+[['email',walletLogin?'Sign in with Doge wallet or email':'Sign in with email'],['deposit',publicInfo.livePayments?'Send Dogecoin':'Request a deposit'],['mining','Start mining'],['withdraw','Withdraw']].map(([i,x])=>'<div class="step"><span class="tile">'+icon(i)+'</span>'+x+'<span class="next">→</span></div>').join('')+'</div></section>'+
    '<section class="wrap section" id="features"><h2>Everything in one dashboard</h2><div class="feature-grid">'+features.map(([i,h,p])=>'<article class="card"><span class="tile">'+icon(i)+'</span><h3>'+h+'</h3><p>'+p+'</p></article>').join('')+'</div></section>'+
    '<section class="wrap section panel" id="faq"><h2>Frequently asked questions</h2>'+(walletLogin?[...faq(),walletFaq]:faq()).map(([q,a])=>'<details><summary>'+q+'</summary><p>'+a+'</p></details>').join('')+'</section></main>'+footer();
}
const operator=()=>esc(publicInfo.operator||'The DogeMine operator');
const contact=()=>publicInfo.contact?'<a href="mailto:'+esc(publicInfo.contact)+'">'+esc(publicInfo.contact)+'</a>':'the support page in your dashboard';
function legal(title,updated,sections){
  return header()+'<main class="wrap section legal" id="content" tabindex="-1"><h1>'+title+'</h1><p class="helptext">Last updated '+updated+'</p>'+
    sections.map(([h,p])=>'<section><h2>'+h+'</h2>'+p+'</section>').join('')+'</main>'+footer();
}
function privacy(){
  return legal('Privacy policy','8 December 2026',[
    ['Who we are','<p>'+operator()+' runs DogeMine, a Dogecoin dashboard. Contact: '+contact()+'.</p>'],
    ['What we collect','<ul><li><b>Your sign-in:</b> your email address, or the Dogecoin address you sign up with.</li><li><b>Your activity:</b> deposits, contracts, withdrawals, balance history, referrals, support messages and notifications.</li><li><b>Sign-in records:</b> the device and browser name of each signed-in session, and the network (IP) address of sign-in attempts, used only to prevent abuse.</li><li><b>Error reports:</b> technical details when a page or the server hits an error (no passwords or codes).</li></ul>'],
    ['How we use it','<p>To run your account, show your balances and history, send sign-in codes and the notifications you choose, answer support requests, and prevent abuse. We don’t sell your data or use it for advertising.</p>'],
    ['Who processes it','<ul><li><b>Supabase</b> sends and checks email sign-in codes.</li><li><b>Resend</b> delivers notification emails.</li><li><b>Cloudflare</b> protects the site and runs the bot check on sign-up.</li><li><b>Our hosting provider</b> stores the database.</li></ul>'],
    ['Cookies and storage','<p>We use one essential cookie to keep you signed in. Your browser also stores a referral link you followed, until your first deposit. There are no tracking or advertising cookies.</p>'],
    ['How long we keep it','<ul><li>Sign-in attempts: 2 days.</li><li>Expired sessions: removed automatically.</li><li>Read notifications: 90 days.</li><li>Error reports: 30 days.</li><li>Your account and its history: until you delete the account.</li></ul>'],
    ['Your choices and rights','<p>On your Account page you can download all your data, turn off notification emails, sign out other devices and delete your account. '+(publicInfo.livePayments?'Contact support to close an account with payment history. Public blockchain records persist.':'Deleting removes your account and its history permanently.')+' Staff notes about your account are deleted with it and can be requested through '+contact()+'. You can also contact us to correct your information or to ask a question about this policy.</p>'],
    ['Changes','<p>We’ll update this page if this changes, and change the date at the top.</p>']
  ]);
}
function terms(){
  return legal('Terms of use','8 December 2026',[
    publicInfo.livePayments?['Dogecoin payments','<p>Confirmed deposits purchase a mining contract at the displayed terms. Withdrawals follow the approval policy shown in your wallet. Blockchain transfers are public and irreversible.</p>'] : ['Simulated payments','<p>DogeMine simulates Dogecoin cloud mining. Balances, deposits, mining rewards and withdrawals are simulated DOGE, which has no value and can’t be exchanged for money or cryptocurrency. <b>Never send real coins to DogeMine.</b> No real funds are received, held or paid out.</p>'],
    ['Your account','<p>Keep access to your email secure. If you sign up with a Dogecoin address, that address is your permanent withdrawal address and can’t be changed. You may use more than one account only if you don’t abuse referrals, limits or support.</p>'],
    ['Fair use','<p>Don’t automate sign-ups, attack or overload the service, try to access other accounts, or post abusive support messages. We may freeze or delete accounts that break these terms, and we may change mining terms, limits and features at any time.</p>'],
    ...(publicInfo.livePayments?[]:[['No warranty','<p>DogeMine is provided as is, for demonstration, without any warranty. Simulated balances may be reset, adjusted or removed. To the extent the law allows, '+operator()+' isn’t liable for any loss arising from using the service.</p>']]),
    ['Contact','<p>Questions about these terms: '+contact()+'.</p>']
  ]);
}
function blog(){
  return header()+'<main class="wrap section" id="content" tabindex="-1"><h1>Mining journal</h1><div class="journal section">'+[
    ['Understanding hashrate','mining-rig','Hashrate measures how many hash calculations a miner attempts per second. Your dashboard shows each contract’s speed and the combined total.'],
    ['Your Dogecoin wallet','dogecoin','The wallet groups deposits and withdrawals in one place. Review the amount and recipient before confirming a withdrawal.'],
    ['Getting started','mascot','Sign in with your email, request a deposit, and watch your contract mine once it is confirmed. Notifications keep you posted.']
  ].map(([h,img,p])=>'<article class="card"><img class="rig" src="/assets/'+img+'.webp" alt=""><h2>'+h+'</h2><p>'+p+'</p></article>').join('')+'</div></main>'+footer();
}
function render(scroll){
  if(!publicLoaded){app.innerHTML='<main class="signin-loading" aria-busy="true">Loading DogeMine…</main>';return}
  if(!Object.keys(publicInfo).length){app.innerHTML='<main>Site settings are unavailable. Refresh to try again.</main>';return}
  const route=location.hash.slice(1)||'home';
  const busy=document.getElementById('entry')?.dataset.challenge;// keep a half-finished sign-in on screen
  if(busy&&!['blog','privacy','terms'].includes(route))return;
  const typed={identifier:document.getElementById('identifier')?.value,'wallet-address':document.getElementById('wallet-address')?.value};
  app.innerHTML=route==='blog'?blog():route==='privacy'?privacy():route==='terms'?terms():home();
  for(const [id,v] of Object.entries(typed)){const el=document.getElementById(id);if(el&&v)el.value=v}
  mountTurnstile();
  if(scroll)requestAnimationFrame(()=>{const el=document.getElementById(route);if(el&&!['home','privacy','terms','blog'].includes(route))el.scrollIntoView();else window.scrollTo(0,0)});
}

// ── Email sign-in ────────────────────────────────────────────────────────
let loginGeneration=0;
async function authRequest(path,payload){
  const response=await fetch('/api/auth/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),cache:'no-store'});
  const body=await response.json().catch(()=>({}));
  if(!response.ok)throw Object.assign(Error(body.error||'Email sign-in is unavailable.'),{status:response.status});
  return body;
}
function showCodeStep(email,message){
  emailSent=email;lastEmail=email;render();
  const code=document.getElementById('email-code');code?.focus();
  const error=document.getElementById('entry-error');if(message&&error)error.textContent=message;
}
function resetEmailStep(){
  loginGeneration++;emailSent=null;render();document.getElementById('identifier')?.focus();
}
async function emailStep(form){
  if(form.dataset.busy)return;
  const button=form.querySelector('.gold'),error=form.querySelector('#entry-error'),generation=loginGeneration;
  const current=()=>form.isConnected&&generation===loginGeneration;
  error.textContent='';
  if(emailSent){
    const field=form.querySelector('#email-code'),token=field.value.trim();
    if(!/^\d{6,10}$/.test(token)){error.textContent='Enter the complete 6–10 digit sign-in code from your latest DogeMine email.';field.focus();return}
    form.dataset.busy='yes';button.disabled=true;
    try{
      const session=await authRequest('verify',{email:emailSent,token});
      if(!current())return;
      if(!session.verified)throw Error('Verification failed. Request a new code.');
      location.assign('/mining-account');return;
    }catch(err){if(current())error.textContent=err.message}
    finally{delete form.dataset.busy;button.disabled=false}
    return;
  }
  const field=form.querySelector('#identifier');
  if(!field.reportValidity())return;
  const email=field.value.trim().toLowerCase();lastEmail=email;
  form.dataset.busy='yes';button.disabled=true;
  try{
    if(needsBotCheck())throw Error('Please wait a moment for the security check to finish, then try again.');
    const turnstile=tsToken||undefined;resetTurnstile();
    await authRequest('otp',{email,turnstile});
    if(current())showCodeStep(email);
  }catch(err){
    if(!current())return;
    // Too many codes requested: the person very likely has a recent code already, so let them enter it.
    if(err.status===429)showCodeStep(email,err.message);else error.textContent=err.message;
  }
  finally{delete form.dataset.busy;button.disabled=false}
}

// Checks a Dogecoin P2PKH address (starts with D) including its checksum, before asking the server.
async function dogeAddress(address){
  const alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  if(typeof address!=='string'||address.length!==34||address[0]!=='D')return false;
  let n=0n;for(const ch of address){const d=alphabet.indexOf(ch);if(d<0)return false;n=n*58n+BigInt(d)}
  const b=new Uint8Array(25);for(let i=24;i>=0;i--){b[i]=Number(n&255n);n>>=8n}
  if(n||b[0]!==0x1e)return false;
  const h=new Uint8Array(await crypto.subtle.digest('SHA-256',await crypto.subtle.digest('SHA-256',b.slice(0,21))));
  return b.slice(21).every((v,i)=>v===h[i]);
}
async function walletStep(form){
  if(form.dataset.busy)return;
  const error=form.querySelector('#wallet-error'),button=form.querySelector('.gold');
  error.textContent='';
  form.dataset.busy='yes';button.disabled=true;
  try{
    if(form.id==='wallet-sign'){
      const signature=form.querySelector('#wallet-signature').value.trim();
      if(!signature)throw Error('Paste the signature from your wallet.');
      await authRequest('wallet/verify',{id:walletChallenge.id,signature});
      location.assign('/mining-account');return;
    }
    const field=form.querySelector('#wallet-address'),address=field.value.trim();
    if(!await dogeAddress(address)){field.focus();throw Error('Enter a valid Dogecoin address that starts with D and has 34 characters.')}
    if(needsBotCheck())throw Error('Please wait a moment for the security check to finish, then try again.');
    const turnstile=tsToken||undefined;resetTurnstile();
    const result=await authRequest('wallet',{address,turnstile});
    if(result.challenge){walletChallenge={address,...result.challenge};render();document.getElementById('wallet-signature')?.focus();return}
    location.assign('/mining-account');
  }catch(err){error.textContent=err.message}
  finally{delete form.dataset.busy;button.disabled=false}
}
app.addEventListener('submit',e=>{
  if(e.target.id==='entry'){e.preventDefault();emailStep(e.target)}
  else if(e.target.id==='wallet-entry'||e.target.id==='wallet-sign'){e.preventDefault();walletStep(e.target)}
});
app.addEventListener('click',e=>{
  if(e.target.closest('[data-action="menu"]'))return document.querySelector('.links')?.classList.toggle('show');
  const m=e.target.closest('[data-method]');if(m){method=m.dataset.method;loginGeneration++;render();document.getElementById(method==='wallet'?'wallet-address':emailSent?'email-code':'identifier')?.focus();return}
  if(e.target.closest('[data-wallet-restart]')){walletChallenge=null;render();return}
  if(e.target.closest('[data-copy-message]')){navigator.clipboard?.writeText(walletChallenge.message).then(()=>{const t=document.getElementById('toast');if(t){t.textContent='Message copied';setTimeout(()=>t.textContent='',2000)}}).catch(()=>{});return}
  if(e.target.closest('[data-email-restart]'))resetEmailStep();
});
window.addEventListener('hashchange',()=>render(true));
render(true);
// Skip link: move focus to the page content without changing the #route.
app.addEventListener('click',e=>{const s=e.target.closest('[data-skip]');if(!s)return;e.preventDefault();const m=document.getElementById('content');if(m){m.focus();m.scrollIntoView()}},true);

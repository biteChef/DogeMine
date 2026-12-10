'use strict';
// Shared mining dashboard, backed by the server-owned ledger at /api/mining.
const app=document.getElementById('app');
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icon=n=>'<img class="ico" src="/assets/icons/'+n+'.svg" alt="">';
const logo='<img class="logo" src="/assets/brand/dogemine-wordmark.svg" alt="DogeMine home">';
const day=86400000;
const money=micro=>(Number(micro)/1e6).toLocaleString('en-US',{minimumFractionDigits:6,maximumFractionDigits:6});
const date=t=>new Date(t).toLocaleDateString(undefined,{month:'short',day:'numeric'});
const time=t=>esc(new Date(t).toLocaleString());
const short=id=>esc(String(id).slice(0,8));
const formatHash=mh=>{const d=mh>=1e6?1e6:mh>=1000?1000:1;return (mh/d).toLocaleString('en-US',{maximumFractionDigits:6})+' '+({1:'MH/s',1000:'GH/s',1000000:'TH/s'}[d])};

let snap=null,range=7,walletTab='Deposit',review=null,dirty=false;
const ledgerView={type:'All',page:0};
const keys={};// idempotency keys per form, reused on retry of the same input

// Referral links: /mining-account?ref=<account id> is remembered until the first deposit.
const refParam=new URLSearchParams(location.search).get('ref');
try{if(refParam)localStorage.setItem('dm-shared-ref',refParam)}catch{}
const savedRef=()=>{try{return localStorage.getItem('dm-shared-ref')||''}catch{return ''}};

function note(msg){const el=document.getElementById('toast');el.textContent=msg;clearTimeout(note.t);note.t=setTimeout(()=>el.textContent='',2600)}

// ── Server ───────────────────────────────────────────────────────────────
async function api(path='',body){
  const res=await fetch('/api/mining'+path,{method:body?'POST':'GET',headers:{...(body?{'Content-Type':'application/json'}:{}),...(savedRef()?{'X-DogeMine-Referral':encodeURIComponent(savedRef()).slice(0,600)}:{})},body:body?JSON.stringify(body):undefined,cache:'no-store'});
  const data=await res.json().catch(()=>({error:'Unexpected server response.'}));
  if(!res.ok)throw Object.assign(Error(data.error||'Unable to load your dashboard.'),{status:res.status});
  snap=data;return data;
}
async function refresh(force){
  try{await api();if(force||!dirty)render()}
  catch(e){if(e.status===401)signedOut();else if(!snap)app.innerHTML='<main class="wrap section"><p class="history-empty">'+esc(e.message)+'</p></main>';else note(e.message)}
}
async function send(path,body,ok){
  try{await api(path,body);dirty=false;review=null;render();if(ok)note(ok);return true}
  catch(e){note(e.message);if(e.status===401)signedOut();return false}
}

// ── Rates and live earnings ──────────────────────────────────────────────
function contractState(c,now){
  if(c.action==='Delete')return 'Retired';
  if(c.action==='Hold')return 'On hold';
  if(c.end<=now)return 'Expired';
  if(c.action==='Pause')return 'Paused';
  if(c.action==='Lock'&&c.until_at>now)return 'Locked';
  return 'Mining';
}
function dailyRate(fixed){// micro-DOGE per MH/s per day, or null while a network rate is pending
  if(snap.terms.mode==='fixed')return fixed;
  return snap.rate?.expires>Date.now()?snap.rate.rate:null;
}
// Ledger credit schedule (owner setting). Earnings between credits are shown live.
const creditLabels={30:'Every 30 minutes',60:'Every hour',120:'Every 2 hours',240:'Every 4 hours',360:'Every 6 hours',720:'Every 12 hours',1440:'Daily'};
const creditEvery=t=>creditLabels[t.credit||60]||'Every '+t.credit+' min';
function nextCredit(t){const p=(t.credit||60)*60000,n=(Math.floor(Date.now()/p)+1)*p;return p>=86400000?new Date(n).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):new Date(n).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})}
function liveEarned(){// earnings since each contract was last credited to the ledger, capped to one refresh interval
  const t=Math.min(Date.now(),snap.asOf+60000),network=snap.terms.mode==='network';let earned=0;
  for(const c of snap.contracts){
    if(contractState(c,t)!=='Mining')continue;
    const end=Math.min(t,c.end,network?(snap.rate?.expires||0):Infinity);
    const daily=network?(snap.rate?.rate||0):c.daily;
    earned+=Math.max(0,end-Math.max(c.settled||0,c.start,c.until_at||0,c.action==='Release'?c.changed||0:0))*daily*c.mh/day;
  }
  return Math.floor(earned);
}
const liveBalance=()=>snap.balance+liveEarned();
const running=()=>snap.contracts.filter(c=>c.start<=Date.now()&&contractState(c,Date.now())==='Mining');
const power=()=>running().reduce((n,c)=>n+c.mh,0);
const perDay=()=>running().reduce((n,c)=>n+c.mh*(dailyRate(c.daily)??0),0);
const rewards=()=>snap.ledger.filter(x=>x.description==='Mining reward');
function rateDetails(){
  if(snap.terms.mode==='fixed')return 'Fixed contract rate';
  if(dailyRate(0)===null)return 'Awaiting a verified network rate · earnings paused';
  return 'Verified block '+snap.rate.height+' · '+esc(snap.rate.sources)+' · '+time(snap.rate.effective);
}
setInterval(()=>{
  if(!snap||document.hidden)return;
  const available=liveBalance(),v=money(available)+' DOGE';
  const walletSwitch=document.querySelector('.wallet-switch');
  if(!dirty&&walletSwitch&&Boolean(walletSwitch.querySelector('[data-value="Buy hashrate"]'))!==(available>0))render();
  document.querySelectorAll('[data-mining-balance]').forEach(el=>el.textContent=v);
},250);

// ── Building blocks ─────────────────────────────────────────────────────
function table(head,rows){return '<div class="tablewrap"><table><thead><tr>'+head.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'}
const list=(head,rows,empty)=>rows.length?table(head,rows):'<p class="history-empty">'+empty+'</p>';
const tabs=(items,current,action)=>'<div class="tabs" role="group">'+items.map(x=>'<button type="button" data-action="'+action+'" data-value="'+x+'" aria-pressed="'+(x===current)+'" class="'+(x===current?'sel':'')+'">'+x+'</button>').join('')+'</div>';
const metric=(title,value,ico,sub)=>'<div class="card"><span class="tile">'+icon(ico)+'</span><small>'+title+'</small><b class="big">'+value+'</b>'+(sub?'<small>'+sub+'</small>':'')+'</div>';
function balance(walletView){return '<div class="card balance"><img class="'+(walletView?'balance-mascot':'balance-coin')+'" src="/assets/'+(walletView?'mascot':'dogecoin')+'.webp" alt=""><small>'+(snap.livePayments?'Available balance':'Available simulated balance')+'</small><strong class="big" data-mining-balance>'+money(liveBalance())+' DOGE</strong>'+(walletView?'':'<div class="row"><a class="btn gold" href="#deposit">↓ Deposit</a><a class="btn" href="#withdraw">↑ Withdraw</a></div>')+'</div>'}
function minedDays(n){
  const start=new Date();start.setHours(0,0,0,0);
  const days=new Map();for(let i=n-1;i>=0;i--){const d=new Date(start);d.setDate(d.getDate()-i);days.set(d.getTime(),0)}
  for(const x of rewards()){const d=new Date(x.created_at);d.setHours(0,0,0,0);if(days.has(d.getTime()))days.set(d.getTime(),days.get(d.getTime())+x.amount_micro)}
  days.set(start.getTime(),days.get(start.getTime())+liveEarned());
  return days;
}
function chart(){
  const days=minedDays(range),values=[...days.values()],total=values.reduce((a,b)=>a+b,0),peak=Math.max(...values)||1e6;
  const points=values.map((v,i)=>i*500/(range-1)+','+(112-v/peak*100)).join(' ');
  const axis=v=>(v/1e6).toLocaleString('en-US',{maximumFractionDigits:6});
  return '<section class="panel"><div class="head"><h2>Mining activity</h2>'+tabs(['7D','30D'],range+'D','range')+'</div>'+
    '<div class="chart-summary"><strong>'+money(total)+' DOGE</strong><small>Mined over '+range+' days</small></div>'+
    '<div class="chart-body"><div class="scale"><span>'+axis(peak)+'</span><span>'+axis(peak/2)+'</span><span>0</span></div>'+
    '<svg class="chart" role="img" aria-label="Daily mined DOGE" viewBox="0 0 500 120" preserveAspectRatio="none"><path d="M0 12h500M0 62h500M0 112h500" stroke="#e7dfd2"/><polygon points="0,112 '+points+' 500,112" fill="#fff0cc"/><polyline points="'+points+'" fill="none" stroke="#d99815" stroke-width="3"/></svg></div>'+
    '<div class="axis"><span>'+date(days.keys().next().value)+'</span><span>Today · '+money(values.at(-1))+' DOGE</span></div>'+
    '<details><summary>Daily amounts</summary>'+table(['Date','DOGE mined'],[...days].reverse().map(([t,v])=>[date(t),money(v)+' DOGE']))+'</details></section>';
}
function statusCard(){
  const now=Date.now(),next=snap.contracts.filter(c=>c.end>now&&c.action!=='Delete').sort((a,b)=>a.end-b.end)[0];
  const tag=power()>0?(dailyRate(0)===null?'Waiting for rate':'● Active'):'No active contract';
  return '<div class="panel mining-status"><div class="head"><h2>Mining status</h2><button type="button" data-calculator>Mining calculator</button></div><p style="margin:14px 0"><span class="tag">'+tag+'</span></p>'+
    '<div class="line">Miner <b>DogeMine Cloud Miner</b></div><div class="line">Hashrate <b>'+formatHash(power())+'</b></div>'+
    '<div class="line">Lifetime mined <b>'+money(rewards().reduce((n,x)=>n+x.amount_micro,0)+liveEarned())+' DOGE</b></div>'+
    '<div class="line">Next expiry <b>'+(next?time(next.end):'—')+'</b></div>'+
    '<div class="line">Ledger credits <b>'+creditEvery(snap.terms)+' · next '+nextCredit(snap.terms)+'</b></div></div>';
}
const refLink=()=>location.origin+'/?ref='+encodeURIComponent(snap.user.id);
const commissions=()=>snap.ledger.filter(x=>x.description==='Referral commission');
function invite(){return '<section class="panel invite-card"><div><h2>Your referral link</h2><div class="row invite-field"><input readonly aria-label="Referral link" value="'+esc(refLink())+'"><button type="button" class="gold" data-action="copy" data-value="'+esc(refLink())+'">'+icon('copy')+' Copy link</button></div></div><div class="invite-total"><small>Total referral commission</small><strong>'+money(commissions().reduce((n,x)=>n+x.amount_micro,0))+' DOGE</strong></div></section>'}

// ── Ledger rows ──────────────────────────────────────────────────────────
const typeOf={'Confirmed demo deposit':'Deposit','Withdrawal reserved':'Withdrawal','Withdrawal declined · refund':'Withdrawal refund'};
function txRows(){
  const withdrawals=new Map(snap.withdrawals.map(w=>[w.id,w]));
  const rows=snap.ledger.map(x=>{
    const [kind,id]=x.reference.split(':'),w=kind==='withdrawal'?withdrawals.get(id):null;
    return {ref:x.reference,type:typeOf[x.description]||x.description,value:x.amount_micro,t:x.created_at,status:w?w.status:'Completed',source:id};
  });
  for(const d of snap.deposits)if(!d.confirmed)rows.push({ref:'request:'+d.id,type:'Deposit request',value:d.amount,t:d.created,status:'Awaiting confirmation',source:d.id,pending:true});
  return rows.sort((a,b)=>b.t-a.t);
}
const receiptButton=x=>'<button type="button" data-action="receipt" data-value="'+esc(x.ref)+'">Receipt</button>';
function transactionHistory(limit){
  let rows=txRows();
  if(limit)rows=rows.slice(0,limit);else if(ledgerView.type!=='All')rows=rows.filter(x=>x.type===ledgerView.type);
  const pages=Math.max(1,Math.ceil(rows.length/10));
  if(!limit)ledgerView.page=Math.min(ledgerView.page,pages-1);
  const visible=limit?rows:rows.slice(ledgerView.page*10,ledgerView.page*10+10);
  return list(['Type','DOGE','Status','Date',''],visible.map(x=>[esc(x.type),(x.pending?'':x.value>0?'+':'')+money(x.value),esc(x.status),date(x.t),receiptButton(x)]),'No transactions yet.')+
    (!limit&&pages>1?'<div class="admin-pager"><button type="button" data-action="page" data-value="-1" '+(!ledgerView.page?'disabled':'')+'>Previous</button> Page '+(ledgerView.page+1)+' of '+pages+' <button type="button" data-action="page" data-value="1" '+(ledgerView.page+1===pages?'disabled':'')+'>Next</button></div>':'');
}
function showReceipt(ref){
  const x=txRows().find(r=>r.ref===ref);if(!x)return;
  const rows=[['Reference',x.ref],['Recorded',new Date(x.t).toLocaleString()],['Amount',money(x.value)+' DOGE'],['Status',x.status]];
  const w=snap.withdrawals.find(v=>v.id===x.source);
  if(w&&x.type.startsWith('Withdrawal'))rows.push(['Recipient',w.address],['Requested',new Date(w.created).toLocaleString()]);
  if(w?.reviewed)rows.push(['Reviewed',new Date(w.reviewed).toLocaleString()]);
  if(w?.receipt)rows.push([w.chain_txid?'Transaction ID':'Payment reference',w.chain_txid||w.receipt]);
  const c=snap.contracts.find(v=>v.deposit===x.source);
  if(c&&['Deposit','Hashpower purchase'].includes(x.type))rows.push(['Purchased power',formatHash(c.mh)],['Contract expires',new Date(c.end).toLocaleString()]);
  const d=document.createElement('dialog');d.className='receipt';
  d.innerHTML='<h2>'+esc(x.type)+' receipt</h2><dl>'+rows.map(([k,v])=>'<dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd>').join('')+'</dl><form method="dialog"><button>Close</button></form>';
  d.addEventListener('close',()=>d.remove());document.body.append(d);d.showModal();
}

// ── Pages ────────────────────────────────────────────────────────────────
const isWallet=()=>Boolean(snap?.user?.wallet);
function overview(){
  const start=new Date().setHours(0,0,0,0),today=rewards().filter(x=>x.created_at>=start).reduce((n,x)=>n+x.amount_micro,0)+liveEarned();
  return '<div class="metrics">'+balance()+metric('Mining speed',formatHash(power()),'mining')+metric('Mined today',money(today)+' DOGE','coins')+'</div>'+
    '<div class="grid">'+chart()+statusCard()+'</div>'+invite()+
    '<div class="panel"><div class="head"><h2>Recent transactions</h2><a href="#transactions">View all →</a></div>'+transactionHistory(3)+'</div>';
}
function contractTable(){
  const now=Date.now();
  const rows=snap.contracts.slice().sort((a,b)=>b.start-a.start).map(c=>{
    const state=contractState(c,now),rate=dailyRate(c.daily);
    return [formatHash(c.mh),time(c.start),c.action==='Hold'?'Frozen during hold':time(c.end),state==='Mining'&&rate!==null?money(c.mh*rate):money(0),money(c.credited),esc(state==='Locked'?'Locked until '+new Date(c.until_at).toLocaleString():state)+(c.reason&&state!=='Mining'?'<small class="admin-id">'+esc(c.reason)+'</small>':'')];
  });
  return '<section class="panel"><h2>Mining contracts</h2>'+list(['Purchased power','Start','Expires','DOGE / day','Credited (DOGE)','Status'],rows,'Request a deposit to start a mining contract.')+'</section>';
}
function mining(){
  return '<div class="grid"><div class="panel miner-card"><h2>DogeMine Cloud Miner</h2><p class="helptext">Daily output · '+money(perDay())+' DOGE</p><p class="helptext">'+rateDetails()+'</p><a class="btn gold" href="#deposit">Buy hashpower</a></div>'+statusCard()+'</div>'+contractTable()+chart();
}
function quote(amount,t=snap.terms){
  if(!(amount>0&&amount<=1000000))return '';
  const mh=amount*1e6/t.price,rate=dailyRate(t.daily);
  return formatHash(mh)+' for '+t.days+' days · '+(rate===null?'Waiting for a verified rate':money(mh*rate)+' DOGE per day · '+money(mh*rate*t.days)+' DOGE over the full term');
}
function depositAddressPanel(){
  const address=snap.depositAddress;
  if(!address && snap.terms.issue_addresses===0)return '<p>New deposit addresses are temporarily paused.</p>';
  if(!address)return '<p>Your deposit address is temporarily unavailable. Please check again shortly.</p>';
  const qr=qrcode(0,'M');
  qr.addData(snap.depositPreview?address:'dogecoin:'+address);
  qr.make();
  return '<div class="deposit-details"><figure aria-label="Scan Dogecoin deposit address">'+qr.createSvgTag(4,16)+'</figure><div><label for="deposit-address">'+(snap.depositPreview?'Preview deposit address':'Your Dogecoin deposit address')+'</label><div class="address-field"><input id="deposit-address" readonly value="'+esc(address)+'"><button type="button" data-action="copy" data-value="'+esc(address)+'">Copy</button></div><p>'+(snap.depositPreview?'Local preview only. This QR and address cannot receive coins.':'Scan or copy this address and send any amount of DOGE. You can use the same address again.')+'</p><p>Mining starts after '+(snap.confirmations??6)+' confirmations. Each '+money(snap.terms.price)+' DOGE buys 1 MH/s.</p></div></div>';
}
function wallet(){
  const canBuy=liveBalance()>0;
  if(walletTab==='Buy hashrate'&&!canBuy){
    walletTab='Deposit';
    if(location.hash==='#purchase')window.history.replaceState(null,'','#deposit');
  }
  const buying=walletTab==='Buy hashrate',w=walletTab==='Withdraw',t=snap.terms,first=!snap.deposits.length,sponsor=first&&savedRef()!==snap.user.id?savedRef():'';
  let form;
  if(buying)form='<form id="balance-purchase-form" data-revision="'+t.revision+'" data-price="'+t.price+'" data-days="'+t.days+'"><p>Spend your available DOGE to start a mining contract. Each '+money(t.price)+' DOGE buys 1 MH/s for '+t.days+' days.</p>'+
    '<label for="d-amount">Amount to spend in DOGE</label><input id="d-amount" name="amount" type="number" min="0.000001" max="1000000" step="0.000001" required placeholder="0.00"><output class="purchase-preview" id="purchase-preview" aria-live="polite"></output>'+
    '<p class="error" role="alert"></p><button class="gold">Buy hashrate</button></form>';
  else if(w&&review)form='<p class="helptext">Review your request · the amount is reserved when you submit.</p><div class="line">Recipient <b style="overflow-wrap:anywhere">'+esc(review.address)+'</b></div><div class="line">Amount <b>'+money(Math.round(review.amount*1e6))+' DOGE</b></div><div class="line">Fee <b>0.000000 DOGE</b></div><button type="button" class="gold" data-action="confirm-withdraw">Submit request</button> <button type="button" data-action="cancel">Back</button>';
  else if(w)form='<form id="withdraw-form"><p class="helptext">Requested DOGE is reserved when you submit. '+(snap.livePayments&&t.auto_withdraw_limit?'Requests up to '+money(t.auto_withdraw_limit)+' DOGE are automatically approved. Larger requests need owner approval. ':'Requests need owner approval. ')+'Minimum '+money(t.min_withdraw)+' DOGE · up to '+money(t.daily_withdraw)+' DOGE per 24 hours.</p><label for="w-address">Recipient DOGE address</label>'+(isWallet()?'<input id="w-address" name="address" readonly value="'+esc(snap.user.wallet)+'"><small>Your wallet account always withdraws to the address you signed up with. It can’t be changed.</small>':'<input id="w-address" name="address" required maxlength="34" placeholder="D…" autocomplete="off">')+'<label for="w-amount">Amount in DOGE</label><input id="w-amount" name="amount" type="number" min=".000001" max="1000000" step=".000001" required placeholder="0.00"><p class="error" id="error"></p><button class="gold">Review withdrawal</button></form>';
  else if(snap.livePayments||snap.depositPreview)form=depositAddressPanel();
  else form='<p class="helptext">Simulated deposits only. No coins are transferred.</p>'+
    '<form id="deposit-form"><p class="helptext">Each '+money(t.price)+' DOGE buys 1 MH/s for '+t.days+' days. The owner confirms simulated deposits before mining starts. Up to '+t.pending_deposits+' requests can await confirmation at once.</p><label for="d-amount">Amount in DOGE</label><input id="d-amount" name="amount" type="number" min=".000001" max="1000000" step=".000001" required placeholder="0.00"><output class="purchase-preview" id="purchase-preview" aria-live="polite"></output>'+
    (first?'<label for="d-sponsor">Referrer account ID <small>(optional, first deposit only)</small></label><input id="d-sponsor" name="sponsor" maxlength="150" value="'+esc(sponsor)+'">':'')+
    '<p class="error" id="error"></p><button class="gold">Create deposit request</button></form>';
  if(w&&!t.withdrawals_open)form='<p>New withdrawal requests are temporarily paused. Existing requests are shown below.</p>';
  if(!w&&!buying&&!snap.livePayments&&!snap.depositPreview&&!t.deposits_open)form='<p class="history-empty">Deposit requests are paused right now. Your balance and existing contracts are not affected; please check back later.</p>';
  if(snap.account?.status==='Frozen')form='<p class="history-empty">Deposits, withdrawals and purchases are paused while your account is frozen.</p><a class="btn" href="#help">Contact support</a>';
  return '<div class="wallet-layout">'+balance(true)+'<div class="wallet-switch">'+tabs(canBuy?['Deposit','Withdraw','Buy hashrate']:['Deposit','Withdraw'],walletTab,'wallet')+'</div><section class="panel form wallet-form"><div class="head"><h2>'+(buying?'Buy hashrate':walletTab+' DOGE')+'</h2><button type="button" data-calculator>Mining calculator</button></div>'+form+'</section>'+(buying?'':walletActivity(w))+'</div>';
}
function walletActivity(w){
  if(w){
    const reserved=snap.withdrawals.filter(x=>['Pending','Approved','Sending'].includes(x.status)).reduce((n,x)=>n+x.amount,0);
    return '<section class="panel"><div class="head"><h2>Withdrawal requests</h2><strong>'+money(reserved)+' DOGE reserved</strong></div>'+list(['Requested','DOGE','Recipient','Status',''],snap.withdrawals.map(x=>[time(x.created),money(x.amount),'<span class="admin-id">'+esc(x.address)+'</span>',esc(x.status),receiptButton({ref:'withdrawal:'+x.id})]),'No withdrawal requests yet.')+'</section>';
  }
  return '<section class="panel"><h2>Deposit tracking</h2>'+list(['Reference','DOGE',snap.livePayments?'Received':'Requested','Status',''],snap.deposits.map(d=>[short(d.id),money(d.amount),time(d.created),d.confirmed?'Confirmed · mining':snap.livePayments?(d.address?'Send '+money(d.amount)+' DOGE to <code>'+esc(d.address)+'</code>':'Preparing address'):'Awaiting owner confirmation',d.confirmed?receiptButton({ref:'deposit:'+d.id}):'']),snap.livePayments?'Confirmed payments will appear here.':'Your deposit requests will appear here.')+'</section>';
}
function transactions(){
  const types=['All',...new Set(txRows().map(x=>x.type))];
  return '<section class="panel"><div class="head"><h2>Transaction history</h2><button type="button" data-action="export">'+icon('transactions')+' Export CSV</button></div><div class="ledger-fields"><label>Type<select data-ledger="type">'+types.map(x=>'<option '+(x===ledgerView.type?'selected':'')+'>'+esc(x)+'</option>').join('')+'</select></label></div>'+transactionHistory(0)+'</section>';
}
function referral(){
  const c=commissions(),rate=snap.terms.commission/100;
  return invite()+'<div class="grid">'+metric('Referred purchases',c.length,'referral')+metric('Commission rate',rate.toLocaleString('en-US',{maximumFractionDigits:2})+'%','coins')+'</div>'+
    '<div class="panel"><h2>Referral commission history</h2>'+(c.length?table(['Date & time','Purchase','Commission'],c.map(x=>[time(x.created_at),short(x.reference.split(':')[1]),money(x.amount_micro)+' DOGE'])):'<div class="history-empty">'+icon('referral-history')+'<p>No referral commissions yet</p></div>')+
    '<small>Share your link. When someone signs in through it and their first confirmed deposit buys hashpower, you earn '+rate+'% of the purchase.</small></div>';
}
function helpGuide(){
  if(snap.livePayments)return '<section class="panel"><h2>Dogecoin payments</h2><p>Scan your deposit QR code or copy your account address and send any DOGE amount. Mining starts after '+snap.confirmations+' confirmations. Withdrawals follow the approval limit shown in the wallet. Each paid withdrawal has a receipt with its transaction ID.</p></section>';
  const t=snap.terms;
  return '<section class="panel"><h2>Mining and wallet guide</h2><details open><summary>What does a deposit buy?</summary><p>Each '+money(t.price)+' simulated DOGE buys 1 MH/s for '+t.days+' days. Deposits are requests until the owner confirms them; confirmation starts the contract.</p></details>'+
    '<details><summary>How are earnings calculated?</summary><p>Reward = MH/s × the contract’s daily rate × active time. Your balance grows live; earnings are added to your transaction history '+creditEvery(t).toLowerCase()+', and in full whenever you request a withdrawal. Mining continues while you are away. Earnings stop at expiry.</p></details>'+
    '<details><summary>What happens during a restriction?</summary><p>Pausing stops earnings while the term continues. A hold freezes earnings and the remaining term. A timed lock stops earnings until its release date.</p></details>'+
    '<details><summary>How do withdrawals work?</summary><p>The requested amount is reserved. The owner either records a payment reference or declines, which returns the amount to your balance.</p></details>'+
    '<details><summary>Simulation terms</summary><p>DogeMine simulates deposits, mining and payouts. Simulated DOGE has no redemption value and no funds are transferred.</p></details></section>';
}

// Support tickets (user side)
let support=null,supportStale=true,supportLoading=false;
async function loadSupport(){
  supportLoading=true;
  try{const res=await fetch('/api/support',{cache:'no-store'}),data=await res.json();if(!res.ok)throw Error(data.error);support=data}
  catch(e){note(e.message||'Support is unavailable right now.')}
  finally{supportLoading=false;supportStale=false}
  if(!dirty)render();
}
window.addEventListener('hashchange',()=>{supportStale=true});
const ticketStatus=s=>'<span class="tag'+(s==='Answered'?'':s==='Closed'?' muted':' warn')+'">'+(s==='Answered'?'New reply':s==='Open'?'Waiting for support':'Closed')+'</span>';
function help(rest){
  if(supportStale&&!supportLoading)loadSupport();
  const id=rest[0]?decodeURIComponent(rest[0]):'';
  if(id){
    const t=support?.tickets.find(x=>x.id===id);
    if(!t)return '<a class="backlink" href="#help">← Help & support</a><section class="panel"><p class="history-empty">'+(support?'Ticket not found.':'Loading…')+'</p></section>';
    return '<a class="backlink" href="#help">← Help & support</a><section class="panel"><div class="head"><div><h2>'+esc(t.subject)+'</h2><small>'+esc(t.category)+' · opened '+time(t.created)+'</small></div>'+ticketStatus(t.status)+'</div>'+
      '<div class="thread">'+t.messages.map(m=>m.kind==='Status'?'<div class="msg status">Ticket '+esc(m.body.toLowerCase())+' by support · '+time(m.created)+'</div>':'<div class="msg'+(m.staff?' staff':'')+'"><small><b>'+(m.staff?'DogeMine support':'You')+'</b> · '+time(m.created)+'</small><p>'+esc(m.body)+'</p></div>').join('')+'</div>'+
      '<form id="ticket-reply-form" data-id="'+esc(t.id)+'"><label for="reply-body">'+(t.status==='Closed'?'This ticket is closed. Replying reopens it.':'Add a reply')+'</label><textarea id="reply-body" name="body" required maxlength="2000"></textarea><button class="gold" style="margin-top:10px">Send reply</button></form></section>';
  }
  const tickets=support?.tickets||[],cats=support?.categories||['Deposit','Withdrawal','Mining','Referral','Account','Other'];
  return helpGuide()+'<section class="panel"><div class="head"><h2>Your support tickets</h2></div>'+
    (support?list(['Subject','Topic','Status','Updated',''],tickets.map(t=>['<a href="#help/'+encodeURIComponent(t.id)+'"><b>'+esc(t.subject)+'</b></a>',esc(t.category),ticketStatus(t.status),time(t.updated),'<a class="btn" href="#help/'+encodeURIComponent(t.id)+'">Open</a>']),'You have no support tickets.'):'<p class="history-empty">Loading…</p>')+'</section>'+
    '<section class="panel"><h2>Contact support</h2><form id="ticket-form" class="form"><label for="t-topic">Topic</label><select id="t-topic" name="category">'+cats.map(c=>'<option>'+esc(c)+'</option>').join('')+'</select><label for="t-subject">Subject</label><input id="t-subject" name="subject" required maxlength="120" placeholder="Short summary"><label for="t-body">Message</label><textarea id="t-body" name="body" required maxlength="2000" placeholder="Tell us what happened. Include deposit or withdrawal references if you have them."></textarea><p class="error"></p><button class="gold">Send to support</button></form></section>';
}
async function postSupport(path,body){
  const res=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store'});
  const data=await res.json().catch(()=>({}));if(!res.ok)throw Error(data.error||'Request failed.');return data;
}
// ── Notifications, account security, exports ──────────────────────────
function frozenBanner(){
  const a=snap.account;if(a?.status!=='Frozen')return '';
  return '<div class="frozen-banner" role="alert"><b>Your account is frozen.</b> '+esc(a.reason)+' · Deposits and withdrawals are paused; mining and your balance are unaffected. <a href="#help">Contact support →</a></div>';
}
function notificationsPage(){
  const n=snap.notifications||[];
  return '<section class="panel"><div class="head"><h2>Notifications</h2>'+(snap.unread?'<button type="button" data-action="read-all">Mark all as read</button>':'')+'</div>'+
    (n.length?'<div class="notice-list">'+n.map(x=>'<a class="notice-item'+(x.read_at?'':' unread')+'" href="'+esc(x.link)+'" data-notification="'+esc(x.id)+'"><span><b>'+esc(x.title)+'</b><small>'+esc(x.body)+'</small></span><small>'+ago(x.created)+'</small></a>').join('')+'</div>':'<div class="history-empty">'+icon('bell')+'<p>No notifications yet. You’ll see deposit confirmations, withdrawals, contract changes and support replies here.</p></div>')+'</section>';
}
const ago=t=>{const m=Math.max(0,Math.round((Date.now()-t)/60000));return m<1?'just now':m<60?m+' min ago':m<1440?Math.round(m/60)+' h ago':Math.round(m/1440)+' d ago'};
let sessions=null,sessionsStale=true;
window.addEventListener('hashchange',()=>{sessionsStale=true});
async function loadSessions(){sessionsStale=false;try{const r=await fetch('/api/auth/sessions',{cache:'no-store'});sessions=(await r.json()).sessions||[]}catch{sessions=[]}if(!dirty)render()}
function device(agent){
  const a=String(agent||'');if(!a)return 'Unknown device';
  const b=/Edg\//.test(a)?'Edge':/OPR\//.test(a)?'Opera':/Firefox\//.test(a)?'Firefox':/Chrome\//.test(a)?'Chrome':/Safari\//.test(a)?'Safari':'Browser';
  const os=/iPhone|iPad/.test(a)?'iOS':/Android/.test(a)?'Android':/Mac OS X/.test(a)?'macOS':/Windows/.test(a)?'Windows':/Linux/.test(a)?'Linux':'';
  return b+(os?' on '+os:'');
}
function accountPage(){
  if(sessionsStale)loadSessions();
  const t=snap.terms;
  return '<section class="panel"><h2>Your account</h2>'+(isWallet()?'<div class="line">Signed up with <b>Dogecoin address</b></div><div class="line">Withdrawal address <b><span class="admin-id">'+esc(snap.user.wallet)+'</span> <span class="tag muted">Permanent</span></b></div>':'<div class="line">Email <b>'+esc(snap.user.email)+'</b></div>')+'<div class="line">Account ID <b><span class="admin-id">'+esc(snap.user.id)+'</span></b></div>'+
    '<div class="line">Status <b>'+(snap.account?.status==='Frozen'?'<span class="tag warn">Frozen</span>':'<span class="tag">Active</span>')+'</b></div>'+(snap.role?'<div class="line">Staff role <b>'+esc(snap.role)+'</b></div>':'')+'</section>'+
    (isWallet()?'':'<section class="panel"><div class="head"><h2>Email notifications</h2><label class="switch"><input type="checkbox" data-email-pref '+(snap.user.emailNotifications?'checked':'')+'> <span>'+(snap.user.emailNotifications?'On':'Off')+'</span></label></div><p class="helptext">Get an email at '+esc(snap.user.email)+' when a deposit is confirmed, a withdrawal is paid or declined, a contract changes, support replies, you earn a referral commission or your balance is adjusted. You’ll always see these in Notifications.</p></section>')+
    yourDataPanel()+'<section class="panel"><div class="head"><h2>Signed-in devices</h2><button type="button" data-action="logout-all">Sign out everywhere</button></div>'+
    '<p class="helptext">You stay signed in for '+t.session_days+' days after your last visit. Sign out any device you don’t recognise.</p>'+
    (sessions?list(['Device','Signed in','Last active','',''],sessions.map(s=>[esc(device(s.agent)),time(s.created||s.seen),s.current?'<span class="tag">This device</span>':ago(s.seen),'<small>Expires '+date(s.expires)+'</small>',s.current?'':'<button type="button" data-action="revoke" data-value="'+esc(s.id)+'">Sign out</button>']),'No active sessions.'):'<p class="history-empty">Loading…</p>')+'</section>';
}
function yourDataPanel(){
  const staff=snap.role;
  return '<section class="panel"><h2>Your data</h2><p class="helptext">Download everything DogeMine stores about you, or delete your account. Read the <a href="/#privacy">privacy policy</a> and <a href="/#terms">terms</a>.</p>'+
    '<div class="row"><a class="btn" href="/api/account/export" download>'+icon('transactions')+' Export my data</a></div>'+
    '<details class="danger-zone"><summary>Delete my account</summary>'+(staff?'<p class="helptext">Staff accounts can’t be deleted here. '+(staff==='Owner'?'The owner account is set by DOGEMINE_OWNER_EMAIL.':'Ask the owner to remove you from the team first.')+'</p>':
      '<p class="helptext">This permanently deletes your account, balance, contracts, history, support tickets and notifications. It can’t be undone'+(isWallet()?'. Signing in with the same Dogecoin address later starts a new, empty account.':', and signing in again with this email later starts a new, empty account.')+'</p>'+
      '<form id="delete-account-form"><label for="delete-confirm">Type <b>DELETE</b> to confirm</label><input id="delete-confirm" name="confirm" autocomplete="off" required><p class="error"></p><button class="danger">Delete my account permanently</button></form>')+'</details></section>';
}
function exportCsv(){
  const cell=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const lines=[['Date (ISO)','Type','DOGE','Status','Reference'].map(cell).join(',')];
  for(const x of txRows())lines.push([new Date(x.t).toISOString(),x.type,(x.value/1e6).toFixed(6),x.status,x.ref].map(cell).join(','));
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([lines.join('\n')],{type:'text/csv'}));a.download='dogemine-transactions-'+new Date().toISOString().slice(0,10)+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
async function postJson(path,body){
  const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store'});
  const data=await r.json().catch(()=>({}));if(!r.ok)throw Error(data.error||'Request failed.');return data;
}

// ── Shell and routing ────────────────────────────────────────────────────
const pageIcons={Overview:'overview',Mining:'mining',Wallet:'wallet',Transactions:'transactions',Referral:'referral',Notifications:'bell',Account:'email',Help:'help',Admin:'activity'};
const pageBody={Overview:overview,Mining:mining,Wallet:wallet,Transactions:transactions,Referral:referral,Notifications:notificationsPage,Account:accountPage,Help:help,Admin:rest=>ownerConsole(rest)};
function render(){
  if(!snap)return;
  const [first='',...rest]=location.hash.slice(1).split('/'),route=first.toLowerCase();
  const pages=Object.keys(pageBody).filter(p=>p!=='Admin'||snap.admin);
  let page=pages.find(p=>p.toLowerCase()===route)||'Overview';
  if(['deposit','withdraw','purchase'].includes(route)){page='Wallet';const tab={deposit:'Deposit',withdraw:'Withdraw',purchase:'Buy hashrate'}[route];if(tab!==walletTab)review=null;walletTab=tab}
  const badges={Admin:snap.role==='Viewer'?0:snap.admin?snap.queue.length:0,Help:snap.support?.answered||0,Notifications:snap.unread||0};
  app.innerHTML='<a class="skip" href="#content" data-skip>Skip to main content</a>'+'<div class="shell"><aside class="side"><a href="/" aria-label="DogeMine home">'+logo+'</a><nav aria-label="Dashboard">'+pages.map(p=>'<a class="'+(page===p?'active':'')+'" href="#'+p.toLowerCase()+'"'+(page===p?' aria-current="page"':'')+'>'+icon(pageIcons[p])+p+(badges[p]?' <small class="tag"><span class="sr-only">, </span>'+badges[p]+'<span class="sr-only"> new</span></small>':'')+'</a>').join('')+
    '<button type="button" data-action="logout">Sign out</button><a class="exit" href="/">'+icon('logout')+' Home</a></nav></aside>'+
    '<main class="main" id="content" tabindex="-1"><header class="head"><h1>'+page+'</h1><div class="row"><button type="button" class="account-chip" data-action="copy" data-value="'+esc(snap.user.wallet||snap.user.id)+'" title="'+(isWallet()?'Copy your wallet address':'Copy your account ID')+'"><img class="account-mark" src="/assets/brand/dogemine-mark.svg" alt=""><span>'+esc(isWallet()?snap.user.wallet.slice(0,6)+'…'+snap.user.wallet.slice(-4):snap.user.email)+'</span>'+icon('copy')+'</button><a class="bell" href="#notifications" aria-label="Notifications'+(snap.unread?', '+snap.unread+' unread':'')+'">'+icon('bell')+(snap.unread?'<span class="count">'+snap.unread+'</span>':'')+'</a><span class="sample">'+(snap.livePayments?'Dogecoin mainnet':snap.depositPreview?'Local demo wallet':'Simulated DOGE')+'</span></div></header>'+
    frozenBanner()+pageBody[page](rest)+'<footer class="dashboard-foot">'+socialFooter(snap.social)+'</footer></main></div>';
  dirty=false;
  const amount=document.getElementById('d-amount'),quotedTerms=snap.terms;
  if(amount)amount.oninput=()=>document.getElementById('purchase-preview').textContent=quote(amount.valueAsNumber,quotedTerms);
}
function signedOut(){
  snap=null;
  app.innerHTML='<a class="skip" href="#content" data-skip>Skip to main content</a>'+'<header class="top"><div class="wrap nav"><a href="/" aria-label="DogeMine home">'+logo+'</a><a class="btn" href="/">Home</a></div></header><main class="wrap section" id="content" tabindex="-1"><section class="panel" style="max-width:560px;margin:40px auto;text-align:center"><img src="/assets/mascot.webp" alt="" style="width:160px;margin:auto"><h1>Your mining dashboard</h1><p class="helptext">Sign in with an email code to open your shared account'+(savedRef()?'. Your referral link is saved and will apply to your first deposit':'')+'.</p><a class="btn gold" href="/#home" style="display:inline-block;margin-top:14px">Sign in</a></section></main>';
}
function openCalculator(){
  const d=document.createElement('dialog');d.className='mining-calculator';
  d.innerHTML='<form method="dialog"><div class="head"><h2>Mining calculator</h2><button>Close</button></div></form><label for="calc-amount">Deposit amount in DOGE</label><input id="calc-amount" type="number" min=".000001" max="1000000" step=".000001" value="100"><p class="helptext">'+money(snap.terms.price)+' DOGE per MH/s · '+snap.terms.days+' days · '+rateDetails()+'</p><div data-estimate aria-live="polite"></div><small>Estimates assume continuous mining at the current rate.</small>';
  const input=d.querySelector('input'),out=d.querySelector('[data-estimate]');
  const update=()=>{const a=input.valueAsNumber,t=snap.terms,rate=dailyRate(t.daily);
    if(!(a>0&&a<=1000000)){out.textContent='Enter a positive amount up to 1,000,000 DOGE.';return}
    if(rate===null){out.textContent='Waiting for a verified network rate.';return}
    const mh=a*1e6/t.price;out.innerHTML=[['Purchased hashrate',formatHash(mh)],['Daily earnings',money(mh*rate)+' DOGE'],['Full-term earnings',money(mh*rate*t.days)+' DOGE']].map(([k,v])=>'<div class="line">'+k+'<b>'+v+'</b></div>').join('')};
  input.oninput=update;d.addEventListener('close',()=>d.remove());document.body.append(d);update();d.showModal();
}
const key=(name,payload)=>{const sig=JSON.stringify(payload);if(keys[name]?.sig!==sig)keys[name]={sig,id:crypto.randomUUID()};return keys[name].id};

// ── Events ───────────────────────────────────────────────────────────────
app.addEventListener('input',()=>{dirty=true});
app.addEventListener('change',async e=>{
  if(e.target.matches('[data-email-pref]')){const on=e.target.checked;e.target.disabled=true;try{snap.user.emailNotifications=(await postJson('/api/notifications/preferences',{email:on})).emailNotifications;note(on?'Email notifications on':'Email notifications off')}catch(err){note(err.message)}render();return}
  if(e.target.dataset.ledger==='type'){ledgerView.type=e.target.value;ledgerView.page=0;render()}
});
app.addEventListener('click',async e=>{
  const n=e.target.closest('[data-notification]');
  if(n){const item=snap.notifications.find(x=>x.id===n.dataset.notification);if(item&&!item.read_at){item.read_at=Date.now();snap.unread=Math.max(0,snap.unread-1);postJson('/api/notifications/read',{id:item.id}).catch(()=>{})}return}
  if(e.target.closest('[data-calculator]'))return openCalculator();
  const b=e.target.closest('[data-action]');if(!b)return;
  const a=b.dataset.action,v=b.dataset.value;
  if(a==='range'){range=parseInt(v);render()}
  else if(a==='wallet'){review=null;location.hash=v==='Buy hashrate'?'purchase':v.toLowerCase()}
  else if(a==='page'){ledgerView.page+=Number(v);render()}
  else if(a==='receipt')showReceipt(v);
  else if(a==='cancel'){review=null;render()}
  else if(a==='copy'){try{await navigator.clipboard.writeText(v);note('Copied')}catch{note('Copy unavailable in this browser')}}
  else if(a==='confirm-withdraw'&&review){b.disabled=true;const r=review;if(!await send('/withdraw',{id:r.id,amount:r.amountText,address:r.address},'Withdrawal requested · awaiting owner review'))b.disabled=false}
  else if(a==='logout'){try{await fetch('/api/auth/logout',{method:'POST'})}finally{location.replace('/')}}
  else if(a==='logout-all'){if(!confirm('Sign out of DogeMine on all devices, including this one?'))return;try{await postJson('/api/auth/logout-all',{})}finally{location.replace('/')}}
  else if(a==='revoke'){try{sessions=(await postJson('/api/auth/revoke',{session:v})).sessions;note('Device signed out');render()}catch(err){note(err.message)}}
  else if(a==='export')exportCsv();
  else if(a==='read-all'){try{snap.unread=(await postJson('/api/notifications/read',{all:true})).unread;snap.notifications.forEach(n=>n.read_at=n.read_at||Date.now());render()}catch(err){note(err.message)}}
});
app.addEventListener('submit',async e=>{
  e.preventDefault();const f=e.target,el=f.elements,button=e.submitter||f.querySelector('button');
  const fail=msg=>{const el=f.querySelector('.error');if(el)el.textContent=msg;else note(msg)};
  if(f.id==='balance-purchase-form'){
    const amount=el.amount.value,spend=Math.round(el.amount.valueAsNumber*1e6);
    if(!Number.isSafeInteger(spend)||spend<=0||spend>liveBalance())return fail('Enter an amount within your available balance.');
    const body={amount,revision:Number(f.dataset.revision)};
    if(!confirm('Spend '+money(spend)+' DOGE from your balance to buy '+formatHash(spend/Number(f.dataset.price))+' for '+f.dataset.days+' days?'))return;
    button.disabled=true;
    if(await send('/purchase',{...body,id:key('purchase',body)},'Hashrate purchased · mining contract started'))delete keys.purchase;
    else button.disabled=false;
  }else if(f.id==='deposit-form'){
    const body={amount:el.amount.value,sponsor:el.sponsor?.value.trim()||''};
    button.disabled=true;
    if(await send('/deposit',{...body,id:key('deposit',body)},'Deposit request created')){try{localStorage.removeItem('dm-shared-ref')}catch{}}
    else button.disabled=false;
  }else if(f.id==='ticket-form'){
    const body={subject:el.subject.value.trim(),category:el.category.value,body:el.body.value.trim()},id=key('ticket',body);
    button.disabled=true;
    try{await postSupport('/api/support/ticket',{...body,id});dirty=false;supportStale=true;note('Ticket sent · we will reply here');location.hash='help/'+id}
    catch(err){fail(err.message);button.disabled=false}
  }else if(f.id==='ticket-reply-form'){
    const body={ticket:f.dataset.id,body:el.body.value.trim()};
    button.disabled=true;
    try{await postSupport('/api/support/reply',{...body,id:key('reply',body)});dirty=false;supportStale=true;note('Reply sent');await refresh(true)}
    catch(err){note(err.message);button.disabled=false}
  }else if(f.id==='delete-account-form'){
    if(el.confirm.value!=='DELETE')return fail('Type DELETE in capital letters to confirm.');
    button.disabled=true;
    try{await postJson('/api/account/delete',{confirm:'DELETE'});location.replace('/?deleted=1')}
    catch(err){fail(err.message);button.disabled=false}
  }else if(f.id==='withdraw-form'){
    const amount=el.amount.valueAsNumber,address=el.address.value.trim();
    if(!(amount>0))return fail('Enter a positive amount.');
    if(Math.round(amount*1e6)>liveBalance())return fail('Amount exceeds your available balance.');
    if(!/^[DA9][1-9A-HJ-NP-Za-km-z]{33}$/.test(address))return fail('Enter a valid Dogecoin mainnet address.');
    review={amount,amountText:el.amount.value,address,id:key('withdraw',{a:el.amount.value,address})};render();
  }
});
window.addEventListener('hashchange',()=>{render();window.scrollTo(0,0);refresh(true)});
refresh(true);
setInterval(()=>{if(!document.hidden&&snap)refresh()},60000);
// Skip link: move focus to the page content without changing the #route.
app.addEventListener('click',e=>{const s=e.target.closest('[data-skip]');if(!s)return;e.preventDefault();const m=document.getElementById('content');if(m){m.focus();m.scrollIntoView()}},true);

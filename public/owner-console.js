'use strict';
// Owner console: the Admin page of /mining-account. Loaded after mining-account.js
// and uses its shared helpers (esc, icon, money, table, note, render, snap…).
let owner=null,ownerKey=null,ownerLoading=null,ownerStale=true,ownerTimer=0;
const ownerView={accountStatus:'All',flow:14,deposits:'Pending',withdrawals:'Pending',contracts:'Active',support:'Needs reply',accountQuery:'',auditArea:'All',auditActor:'All',auditQuery:'',auditFrom:'',auditTo:'',depositQuery:'',withdrawalQuery:'',contractQuery:'',page:{}};
const OWNER_SECTIONS=['Overview','Accounts','Deposits','Withdrawals','Contracts','Support','Team','Audit log','Settings','System'];
const can=p=>Boolean(owner?.permissions?.includes(p));
const readOnly=what=>'<p class="readonly-note">Your '+esc(owner.role)+' role can view '+what+' but not change it.</p>';
const slug=s=>s.toLowerCase().replace(/\s+/g,'-');
const who=(email,id)=>esc(email||'—')+(id?'<small class="admin-id">'+esc(id)+'</small>':'');
const kpi=(title,value,sub,ico)=>'<div class="card">'+(ico?'<span class="tile" aria-hidden="true">'+icon(ico)+'</span>':'')+'<small>'+title+'</small><b class="big">'+value+'</b>'+(sub?'<small>'+sub+'</small>':'')+'</div>';
const filterTabs=(items,current,key,label)=>'<div class="tabs" role="group" aria-label="'+esc(label||'Filter')+'">'+items.map(x=>'<button type="button" data-owner-filter="'+key+'" data-value="'+esc(x)+'" aria-pressed="'+(x===current)+'" class="'+(x===current?'sel':'')+'">'+esc(x)+'</button>').join('')+'</div>';
const plural=(n,w)=>n+' '+w+(n===1?'':'s');
const amountTag=v=>(v>0?'+':'')+money(v);
const accountLink=(id,email)=>'<a href="#admin/accounts/'+encodeURIComponent(id)+'">'+esc(email||id)+'</a>';

// ── Data ─────────────────────────────────────────────────────────────────
// Each section asks the server for just what it shows (one page of a list, or totals), so the
// console stays quick however many accounts there are.
let ownerSection='Overview',ownerSub='';
function ownerQuery(section,sub){
  const v=ownerView,pg=v.page[section]||0,qs=new URLSearchParams();
  const set=(k,val)=>{if(val!==''&&val!=null)qs.set(k,val)};
  if(section==='Overview'){set('view','overview');set('days',v.flow);set('tz',-new Date().getTimezoneOffset())}
  else if(section==='Accounts'){if(sub){set('view','account');set('id',sub)}else{set('view','accounts');set('q',v.accountQuery.trim());set('status',v.accountStatus==='Frozen'?'Frozen':'');set('page',pg)}}
  else if(section==='Deposits'){set('view','deposits');set('filter',v.deposits);set('q',v.depositQuery.trim());set('page',pg)}
  else if(section==='Withdrawals'){set('view','withdrawals');set('filter',v.withdrawals);set('q',v.withdrawalQuery.trim());set('page',pg)}
  else if(section==='Contracts'){set('view','contracts');set('group',v.contracts);set('q',v.contractQuery.trim());set('page',pg)}
  else if(section==='Support'){set('view','support');if(sub)set('ticket',sub);else{set('filter',v.support);set('page',pg)}}
  else if(section==='Audit log'){set('view','audit');for(const [k,f] of [['area','auditArea'],['actor','auditActor']])if(v[f]!=='All')set(k,v[f]);
    if(v.auditFrom)set('from',new Date(v.auditFrom+'T00:00:00').getTime());if(v.auditTo)set('to',new Date(v.auditTo+'T00:00:00').getTime()+day);set('q',v.auditQuery.trim());set('page',pg)}
  else set('view',slug(section));
  return '?'+qs.toString();
}
// Re-rendering replaces the search box; keep the cursor where the user is typing.
function keepFocus(fn){
  const el=document.activeElement,k=el?.dataset?.ownerInput,pos=el?.selectionStart;fn();
  if(k){const again=app.querySelector('[data-owner-input="'+k+'"]');if(again){again.focus();try{again.setSelectionRange(pos,pos)}catch{}}}
}
async function loadOwner(query){
  ownerLoading=query;
  try{
    const res=await fetch('/api/admin'+query,{cache:'no-store'}),data=await res.json();
    if(!res.ok)throw Error(data.error||'Unable to load the owner console.');
    if(ownerLoading===query){owner=data;ownerKey=query;ownerStale=false}
  }catch(e){note(e.message);ownerStale=false;ownerKey=query}
  finally{if(ownerLoading===query)ownerLoading=null}
  if(!dirty)keepFocus(render);
}
async function ownerSend(path,body,ok){
  try{
    const res=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store'});
    const data=await res.json().catch(()=>({}));
    if(!res.ok)throw Error(data.error||'Request failed.');
    note(ok);dirty=false;ownerStale=true;await refresh(true);return true;
  }catch(e){note(e.message);return false}
}
window.addEventListener('hashchange',()=>{ownerStale=true});
setInterval(()=>{if(!document.hidden)ownerStale=true},60000);

const stateTag=s=>'<span class="tag'+(s==='Mining'?'':s==='Expired'||s==='Retired'?' muted':' warn')+'">'+esc(s)+'</span>';
const statusTag=s=>'<span class="tag'+(['Confirmed','Paid','Closed','Answered'].includes(s)?(s==='Closed'?' muted':''):s==='Declined'?' muted':' warn')+'">'+esc(s)+'</span>';
function pager(d,what){
  if(!d||d.total==null)return '';
  const pages=Math.max(1,Math.ceil(d.total/d.pageSize)),from=d.total?d.page*d.pageSize+1:0,to=Math.min(d.total,(d.page+1)*d.pageSize);
  return '<nav class="admin-pager" aria-label="'+esc(what)+' pages"><span>'+(d.total?from+'–'+to+' of '+d.total:'0')+' '+esc(what)+'</span>'+(pages>1?' <button type="button" data-owner-page="-1" '+(d.page?'':'disabled')+'>Previous</button> Page '+(d.page+1)+' of '+pages+' <button type="button" data-owner-page="1" '+(d.page+1>=pages?'disabled':'')+'>Next</button>':'')+'</nav>';
}
const search=(key,placeholder,label)=>'<label>'+(label||'Search')+'<input type="search" data-owner-input="'+key+'" placeholder="'+esc(placeholder)+'" value="'+esc(ownerView[key])+'"></label>';

// ── Sections ─────────────────────────────────────────────────────────────
function ownerOverview(){
  const now=Date.now(),k=owner.kpis,c=owner.contracts,p=owner.pending,lastJob=owner.lastJob,lastBackup=owner.lastBackup?.at;
  const total=d=>{const r=owner.totals.find(x=>x.description===d);return {amount:r?.amount||0,count:r?.count||0}};
  const attention=[
    p.deposits&&['#admin/deposits',plural(p.deposits,'deposit')+' to confirm · oldest '+ago(p.oldestDeposit),money(p.depositAmount)+' DOGE'],
    p.withdrawals&&['#admin/withdrawals',plural(p.withdrawals,'withdrawal')+' to review · oldest '+ago(p.oldestWithdrawal),money(p.withdrawalAmount)+' DOGE'],
    p.tickets&&['#admin/support',plural(p.tickets,'support ticket')+' waiting for a reply','Oldest '+ago(p.oldestTicket)],
    owner.poll?.issue&&owner.terms.mode==='network'&&['#admin/settings','Network rate feed: '+owner.poll.issue,'Earnings paused'],
    c.restricted&&['#admin/contracts',plural(c.restricted,'contract')+' paused, held or locked','Review'],
    c.expiring&&['#admin/contracts',plural(c.expiring,'contract')+' expiring within 7 days','Next '+new Date(c.nextExpiry).toLocaleDateString()],
    k.frozen&&['#admin/accounts',plural(k.frozen,'frozen account'),'Review'],
    owner.errors24&&['#admin/system',plural(owner.errors24,'error')+' recorded in the last 24 hours','Check errors'],
    lastJob&&!lastJob.ok&&['#admin/system','Last background job run failed','Check jobs'],
    (!lastJob||now-lastJob.started>3*3600000)&&['#admin/system','Background jobs have not run in over 3 hours',lastJob?'Last '+ago(lastJob.started):'Never run'],
    owner.email.failed24&&['#admin/system',plural(owner.email.failed24,'email')+' failed to send in the last 24 hours','Check email'],
    can('settings')&&!owner.email.configured&&['#admin/system','Notification emails are not configured','Set up email'],
    can('backup')&&(!lastBackup||now-lastBackup>7*day)&&['#admin/system','No backup in the last 7 days',lastBackup?'Last '+ago(lastBackup):'Never']
  ].filter(Boolean);
  const dep=total('Confirmed demo deposit');
  return '<h1 class="sr-only">Owner console overview</h1><div class="kpis">'+
      kpi('Accounts',k.accounts,k.newAccounts+' new this week','referral')+
      kpi('Active hashrate',formatHash(c.hashrate),plural(c.running||0,'mining contract'),'mining')+
      kpi('User balances',money(k.liabilities),'credited DOGE · '+creditEvery(owner.terms).toLowerCase(),'wallet')+
      kpi('Daily payout',money(c.payout),'DOGE per day at current rates','coins')+
      kpi('Deposits confirmed',money(dep.amount),plural(dep.count,'deposit')+' · '+money(p.depositAmount)+' pending','deposit')+
      kpi('Withdrawals paid',money(p.paidAmount),p.paid+' paid · '+money(p.withdrawalAmount)+' reserved','withdraw')+
      kpi('Mining rewards credited',money(total('Mining reward').amount),'all time','activity')+
      kpi('Referral commissions',money(total('Referral commission').amount),plural(total('Referral commission').count,'payout'),'referral')+
    '</div>'+
    '<section class="panel"><h2>Needs attention</h2><div class="attention">'+(attention.length?attention.map(([href,label,meta])=>'<a href="'+href+'"><span>'+esc(label)+'</span><b>'+esc(meta)+' →</b></a>').join(''):'<a class="ok" href="#admin/audit-log"><span>All caught up: nothing is waiting for review.</span><b>Audit log →</b></a>')+'</div></section>'+
    flowChart()+
    '<div class="split"><section class="panel"><div class="head"><h2>Recent owner activity</h2><a href="#admin/audit-log">Audit log →</a></div>'+
      list(['When','Action','Account'],owner.recentAudit.map(x=>[ago(x.at),esc(x.action)+(x.detail?'<small class="admin-id wrapcell">'+esc(x.detail)+'</small>':''),esc(x.account_email||'—')]),'No owner actions yet.')+'</section>'+
    '<section class="panel"><div class="head"><h2>Largest balances</h2><a href="#admin/accounts">Accounts →</a></div>'+
      list(['Account','Balance','Hashrate'],owner.topBalances.map(a=>[accountLink(a.id,a.email||a.wallet),money(a.balance),formatHash(a.hashrate)]),'No balances yet.')+
      '<div class="line">Reward mode <b>'+(owner.terms.mode==='fixed'?'Fixed contract rate':'Verified network estimate')+'</b></div><div class="line">Price <b>'+money(owner.terms.price)+' DOGE per MH/s</b></div><div class="line">Term <b>'+owner.terms.days+' days</b></div><a href="#admin/settings">Mining settings →</a></section></div>';
}
function flowChart(){
  const n=owner.days,days=[];
  for(let i=0;i<n;i++)days.push({t:(owner.firstDay+i)*day-owner.tzOffset,dep:0,wd:0,rw:0});
  for(const [key,rows] of [['dep',owner.flows.deposits],['wd',owner.flows.withdrawals],['rw',owner.flows.rewards]])
    for(const r of rows){const s=days[r.d-owner.firstDay];if(s)s[key]+=r.amount}
  const peak=Math.max(1e6,...days.flatMap(d=>[d.dep,d.wd,d.rw])),w=700/n,bw=Math.max(2,w/4);
  const series=[['dep','#d99815','Deposits confirmed'],['wd','#8a5a2b','Withdrawals paid'],['rw','#509451','Mining rewards']];
  const bars=days.map((d,i)=>series.map(([k,c],j)=>{const h=d[k]/peak*140;return h>0?'<rect x="'+(i*w+w/2-1.5*bw+j*bw).toFixed(1)+'" y="'+(150-h).toFixed(1)+'" width="'+(bw-1).toFixed(1)+'" height="'+h.toFixed(1)+'" rx="2" fill="'+c+'"><title>'+date(d.t)+' · '+series[j][2]+': '+money(d[k])+' DOGE</title></rect>':''}).join('')).join('');
  const totals=series.map(([k])=>days.reduce((s,d)=>s+d[k],0));
  return '<section class="panel"><div class="head"><h2>Daily flows</h2>'+filterTabs(['14D','30D'],n+'D','flow','Chart period')+'</div>'+
    '<div class="legend">'+series.map(([,c,l],i)=>'<span><i style="background:'+c+'" aria-hidden="true"></i>'+l+' · <b>'+money(totals[i])+'</b></span>').join('')+'</div>'+
    '<div class="chart-body"><div class="scale" aria-hidden="true"><span>'+(peak/1e6).toLocaleString('en-US',{maximumFractionDigits:2})+'</span><span>'+(peak/2e6).toLocaleString('en-US',{maximumFractionDigits:2})+'</span><span>0</span></div>'+
    '<svg class="bars" viewBox="0 0 700 155" preserveAspectRatio="none" role="img" aria-label="Daily deposits, withdrawals and mining rewards in DOGE. The table below lists each day."><path d="M0 10h700M0 80h700M0 150h700" stroke="#e7dfd2"/>'+bars+'</svg></div>'+
    '<div class="axis" aria-hidden="true"><span>'+date(days[0].t)+'</span><span>Today</span></div>'+
    '<details><summary>Daily amounts</summary>'+table(['Date','Deposits','Withdrawals','Rewards'],days.slice().reverse().map(d=>[date(d.t),money(d.dep),money(d.wd),money(d.rw)]))+'</details></section>';
}
function ownerAccounts(id){
  if(id)return accountDetail();
  const now=Date.now();
  return '<section class="panel"><div class="head"><h2>Accounts</h2></div>'+
    '<div class="owner-filters">'+search('accountQuery','Email, account ID or Dogecoin address')+filterTabs(['All','Frozen'],ownerView.accountStatus,'accountStatus','Account status')+'</div>'+
    list(['Account','Joined','Balance','Hashrate','Deposited','Withdrawn','Tickets','Last session',''],owner.rows.map(a=>[
      who(a.email||a.wallet,a.id)+(a.wallet?'<span class="tag muted">Wallet</span> ':'')+(a.status==='Frozen'?'<span class="flag">Frozen</span>':''),date(a.created_at),money(a.balance),formatHash(a.hashrate),money(a.deposited),money(a.withdrawn),a.open_tickets?'<span class="tag warn">'+a.open_tickets+' open</span>':'—',
      a.session_expires?(a.session_expires>now?'<span class="tag">Signed in</span>':ago(a.session_expires-3600000)):'Never','<a class="btn" href="#admin/accounts/'+encodeURIComponent(a.id)+'" aria-label="View '+esc(a.email||a.wallet||a.id)+'">View</a>'
    ]),'No accounts match.')+pager(owner,'accounts')+'</section>';
}
function accountDetail(){
  const a=owner.account,back='<a class="backlink" href="#admin/accounts">← All accounts</a>';
  if(!a)return back+'<section class="panel"><p class="history-empty">Account not found.</p></section>';
  const id=a.id,deps=owner.deposits,wds=owner.withdrawals,name=a.email||a.wallet||a.id;
  return back+
    '<section class="panel"><div class="head"><div><h2>'+esc(name)+'</h2><small class="admin-id">'+esc(id)+'</small></div><button type="button" data-action="copy" data-value="'+esc(id)+'">'+icon('copy')+' Copy ID</button></div>'+
    (a.wallet?'<div class="line">Signed up with <b>Dogecoin address</b></div><div class="line">Withdrawal address <b><span class="admin-id">'+esc(a.wallet)+'</span> <span class="tag muted">Permanent</span></b></div>':'')+'<div class="line">Joined <b>'+time(a.created_at)+'</b></div><div class="line">Referred by <b>'+(owner.sponsor?accountLink(owner.sponsor.id,owner.sponsor.email||owner.sponsor.wallet):'—')+'</b></div><div class="line">Referred accounts <b>'+(owner.referred.map(r=>accountLink(r.id,r.email||r.wallet)).join(', ')||'—')+'</b></div></section>'+
    '<div class="kpis">'+kpi('Balance',money(a.balance),'DOGE')+kpi('Active hashrate',formatHash(a.hashrate),plural(owner.contracts.length,'contract'))+kpi('Deposited',money(a.deposited),deps.filter(d=>!d.confirmed).length+' pending')+kpi('Withdrawn',money(a.withdrawn),wds.filter(w=>w.status==='Pending').length+' pending')+'</div>'+
    accountControls(a)+
    (can('money')?'<section class="panel"><h2>Adjust balance</h2><p class="helptext" id="adjust-help">Credit or deduct DOGE. Use a minus sign to deduct. Every adjustment is recorded in the audit log.</p><form class="row owner-adjust" data-account="'+esc(id)+'" aria-describedby="adjust-help"><label>Amount (DOGE)<input name="amount" required placeholder="e.g. 5 or -2.5" inputmode="decimal" pattern="-?[0-9]{1,7}(\\.[0-9]{1,6})?"></label><label>Reason<input name="reason" required maxlength="200" placeholder="Visible in the audit log" style="width:320px"></label><button class="gold">Record adjustment</button></form></section>':'')+
    '<section class="panel"><h2>Contracts</h2>'+contractForms(owner.contracts,'This account has no contracts.')+'</section>'+
    '<div class="split"><section class="panel"><h2>Deposits</h2>'+list(['Requested','DOGE','Status'],deps.map(d=>[time(d.created),money(d.amount),statusTag(d.confirmed?'Confirmed':'Pending')]),'No deposits.')+'</section>'+
    '<section class="panel"><h2>Withdrawals</h2>'+list(['Requested','DOGE','Status'],wds.map(w=>[time(w.created),money(w.amount),statusTag(w.status)+(w.receipt?'<small class="admin-id">'+esc(w.chain_txid||w.receipt)+'</small>':'')]),'No withdrawals.')+'</section></div>'+
    '<section class="panel"><h2>Support tickets</h2>'+list(['Subject','Status','Updated'],owner.tickets.map(t=>['<a href="#admin/support/'+encodeURIComponent(t.id)+'">'+esc(t.subject)+'</a>',statusTag(t.status),ago(t.updated)]),'No tickets.')+'</section>'+
    '<section class="panel"><h2>Ledger</h2>'+list(['Date','Entry','DOGE','Reference'],owner.ledger.map(x=>[time(x.created_at),esc(x.description==='Confirmed demo deposit'?'Confirmed deposit':x.description),amountTag(x.amount_micro),'<span class="admin-id">'+esc(x.reference)+'</span>']),'No ledger entries.')+(owner.ledger.length>=200?'<p class="helptext">Showing the latest 200 entries. The full ledger is in a backup.</p>':'')+'</section>';
}
function accountControls(a){
  const frozen=a.status==='Frozen',history=owner.statusHistory||[],notes=owner.notes||[];
  const statusPanel='<section class="panel"><div class="head"><h2>Account status</h2>'+(frozen?'<span class="tag warn">Frozen</span>':'<span class="tag">Active</span>')+'</div>'+
    (frozen?'<p class="helptext">Frozen: '+esc(a.status_reason)+'. Deposits and withdrawals are blocked; mining continues.</p>':'<p class="helptext">Freezing blocks new deposits and withdrawals. The reason is shown to the user.</p>')+
    (can('accounts')?'<form class="row owner-status" data-account="'+esc(a.id)+'" data-status="'+(frozen?'Active':'Frozen')+'"><label>Reason <small>(shown to the user)</small><input name="reason" required maxlength="200" style="width:320px" placeholder="'+(frozen?'e.g. Verification complete':'e.g. Verifying recent activity')+'"></label><button class="'+(frozen?'gold':'')+'">'+(frozen?'Unfreeze account':'Freeze account')+'</button></form>':'')+
    (history.length?'<details><summary>Status history</summary>'+table(['When','Status','Reason','By'],history.map(h=>[time(h.at),esc(h.status),esc(h.reason),esc(h.email||'')]))+'</details>':'')+'</section>';
  const notesPanel='<section class="panel"><h2>Private notes</h2><p class="helptext">Visible to staff only, never to the user.</p>'+
    (can('notes')?'<form class="owner-note" data-account="'+esc(a.id)+'"><label class="sr-only" for="note-body">New note</label><textarea id="note-body" name="body" required maxlength="1000" placeholder="Add a note…" style="min-height:70px"></textarea><button class="gold" style="margin-top:8px">Add note</button></form>':'')+
    (notes.length?'<div class="thread">'+notes.map(n=>'<div class="msg"><small><b>'+esc(n.email||'')+'</b> · '+time(n.created)+'</small><p>'+esc(n.body)+'</p></div>').join('')+'</div>':'<p class="history-empty">No notes yet.</p>')+'</section>';
  return '<div class="split">'+statusPanel+notesPanel+'</div>';
}
function ownerDeposits(){
  const f=ownerView.deposits;
  return '<section class="panel"><div class="head"><h2>Deposits</h2>'+filterTabs(['Pending','Confirmed','All'],f,'deposits','Deposit status')+'</div>'+
    '<div class="owner-filters">'+search('depositQuery','Email, account or deposit ID')+'</div>'+
    list(['Requested','Account','DOGE','Buys','Referrer','Status',''],owner.rows.map(d=>[
      time(d.created)+'<small class="admin-id">'+short(d.id)+'</small>',accountLink(d.owner,d.email||d.wallet),money(d.amount),formatHash(d.amount/d.price)+'<small class="admin-id">'+d.days+' days</small>',esc(d.sponsor_email||'—'),
      d.confirmed?statusTag('Confirmed')+'<small class="admin-id">'+time(d.confirmed)+' · '+esc(d.reviewer_email||'')+'</small>':statusTag('Pending')+(Date.now()-d.created>day?'<span class="flag">Waiting over 24 h</span>':''),
      snap.livePayments||d.confirmed||!can('money')?'':'<form class="row owner-review" data-id="'+esc(d.id)+'"><button class="gold" value="Confirm" aria-label="Confirm deposit '+short(d.id)+'">Confirm</button></form>'
    ]),f==='Pending'?'No deposits waiting for confirmation.':'No deposits match.')+pager(owner,'deposits')+'</section>';
}
function withdrawalFlags(w){
  const flags=[];
  if(w.flag_shared)flags.push('Address used by another account');
  if(w.flag_new)flags.push('Account under 24 h old');
  if(w.flag_nodeposit)flags.push('No confirmed deposits');
  if(w.flag_negative)flags.push('Negative balance');
  return flags.map(f=>'<span class="flag">'+f+'</span>').join('');
}
function ownerWithdrawals(){
  const f=ownerView.withdrawals;
  return '<section class="panel"><div class="head"><h2>Withdrawals</h2>'+filterTabs(['Pending','Approved','Sending','Paid','Declined','All'],f,'withdrawals','Withdrawal status')+'</div>'+
    '<div class="owner-filters">'+search('withdrawalQuery','Email, address, ID or reference')+
    (snap.livePayments&&can('money')&&owner.rows.some(w=>w.status==='Pending')?'<label><input type="checkbox" data-payout-page> Select pending on this page</label><button type="button" data-approve-selected>Approve selected</button>':'')+'</div>'+
    list(['Requested','Account','DOGE','Recipient','Status',''],owner.rows.map(w=>[
      (snap.livePayments&&can('money')&&w.status==='Pending'?'<input type="checkbox" data-payout-id="'+esc(w.id)+'" aria-label="Select withdrawal '+short(w.id)+'"> ':'')+time(w.created)+'<small class="admin-id">'+short(w.id)+'</small>',accountLink(w.owner,w.email||w.wallet)+(w.status==='Pending'?'<span class="flags">'+withdrawalFlags(w)+'</span>':''),money(w.amount),'<span class="admin-id wrapcell">'+esc(w.address)+'</span>',
      statusTag(w.status)+(w.reviewed?'<small class="admin-id">'+time(w.reviewed)+' · '+esc(w.reviewer_email||(w.reviewer==='automatic'?'Automatic approval':''))+(w.receipt?' · '+esc(w.chain_txid||w.receipt):'')+'</small>':''),
      w.status==='Pending'&&can('money')?'<form class="row owner-review" data-id="'+esc(w.id)+'">'+(snap.livePayments?'':'<input name="receipt" maxlength="150" placeholder="Payment reference" aria-label="Payment reference for '+short(w.id)+'" style="width:170px">')+'<button class="gold" value="Paid">'+(snap.livePayments?'Approve payout':'Mark paid')+'</button><button value="Declined">Decline</button></form>':''
    ]),f==='Pending'?'No withdrawals waiting for review.':'No withdrawals match.')+pager(owner,'withdrawals')+'</section>';
}
function contractForms(contracts,empty){
  const acts=s=>s==='Retired'?[]:s==='Expired'?['Delete']:s==='Mining'?['Pause','Hold','Lock','Delete']:['Release','Delete'];
  const label={Pause:'Pause',Hold:'Hold',Lock:'Lock',Release:'Release',Delete:'Retire'};
  return contracts.length?contracts.map(c=>{
    const s=c.state,a=acts(s),fid='c-'+short(c.deposit);
    return '<form class="contract-action owner-contract" data-id="'+esc(c.deposit)+'" data-version="'+(c.version||0)+'" aria-label="Contract '+short(c.deposit)+'"><div class="head"><strong>'+formatHash(c.mh)+' · '+money(c.credited)+' DOGE credited</strong>'+stateTag(s==='Locked'?'Locked until '+new Date(c.until_at).toLocaleDateString():s)+'</div>'+
      '<small>'+accountLink(c.owner,c.email||c.wallet)+' · contract '+short(c.deposit)+' · '+time(c.start)+' → '+time(c.end)+(c.reason?' · “'+esc(c.reason)+'”':'')+'</small>'+
      (a.length&&can('money')?'<div class="row"><label for="'+fid+'-a">Action</label><select id="'+fid+'-a" name="action">'+a.map(x=>'<option value="'+x+'">'+label[x]+'</option>').join('')+'</select><label>Reason<input name="reason" required maxlength="200" placeholder="Required · shown in audit log"></label><label data-lock hidden>Lock days<input name="days" type="number" min="1" max="36500" value="7"></label><button>Apply</button></div>':'')+'</form>';
  }).join(''):'<p class="history-empty">'+empty+'</p>';
}
function ownerContracts(){
  return '<section class="panel"><div class="head"><h2>Contracts</h2>'+filterTabs(['Active','Restricted','Ended','All'],ownerView.contracts,'contracts','Contract state')+'</div>'+
    '<div class="owner-filters">'+search('contractQuery','Email or contract ID')+'</div>'+
    contractForms(owner.rows,'No contracts in this view.')+pager(owner,'contracts')+'</section>';
}
function ownerSupport(id){
  if(id)return ticketDetail();
  return '<section class="panel"><div class="head"><h2>Support tickets</h2>'+filterTabs(['Needs reply','Answered','Closed','All'],ownerView.support,'support','Ticket status')+'</div>'+
    list(['Subject','Account','Topic','Status','Messages','Updated'],owner.rows.map(t=>['<a href="#admin/support/'+encodeURIComponent(t.id)+'"><b>'+esc(t.subject)+'</b></a><small class="admin-id wrapcell">'+esc((t.last_message||'').slice(0,90))+'</small>',esc(t.email||t.wallet),esc(t.category),statusTag(t.status==='Open'?'Needs reply':t.status),t.messages,ago(t.updated)]),'No tickets in this view.')+pager(owner,'tickets')+'</section>';
}
function ticketDetail(){
  const t=owner.ticket,back='<a class="backlink" href="#admin/support">← All tickets</a>';
  if(!t)return back+'<section class="panel"><p class="history-empty">Ticket not found.</p></section>';
  const name=t.email||t.wallet;
  return back+'<section class="panel"><div class="head"><div><h2>'+esc(t.subject)+'</h2><small>'+esc(t.category)+' · opened '+time(t.created)+' by '+accountLink(t.owner,name)+'</small></div>'+statusTag(t.status==='Open'?'Needs reply':t.status)+'</div>'+
    '<div class="thread">'+owner.thread.map(m=>m.kind==='Status'?'<div class="msg status">'+esc(m.body)+' by '+esc(m.email)+' · '+time(m.created)+'</div>':'<div class="msg'+(m.staff?' staff':'')+'"><small><b>'+(m.staff?'DogeMine support':esc(m.email||name))+'</b> · '+time(m.created)+'</small><p>'+esc(m.body)+'</p></div>').join('')+'</div>'+
    (can('support')?'<form class="owner-ticket" data-id="'+esc(t.id)+'"><label for="ticket-reply">Reply to '+esc(name)+'</label><textarea id="ticket-reply" name="body" maxlength="2000" placeholder="Write your reply…"></textarea><div class="row" style="margin-top:10px"><button class="gold" value="Reply">Send reply</button>'+(t.status==='Closed'?'<button value="Reopen">Reopen ticket</button>':'<button value="Close">Close ticket</button>')+'</div></form>':readOnly('this ticket'))+'</section>';
}
function ownerTeam(){
  const rows=owner.staff.map(m=>[esc(m.email)+(m.account?'':'<small class="admin-id">Has not signed in yet</small>'),'<span class="tag'+(m.role==='Owner'?'':' muted')+'">'+m.role+'</span>',m.role==='Owner'?'Set by DOGEMINE_OWNER_EMAIL':m.at?time(m.at)+' · '+esc(m.actor_email||''):'—',
    can('staff')&&m.role!=='Owner'?'<form class="row owner-staff" data-email="'+esc(m.email)+'"><select name="role" aria-label="Role for '+esc(m.email)+'"><option '+(m.role==='Support'?'selected':'')+'>Support</option><option '+(m.role==='Viewer'?'selected':'')+'>Viewer</option></select><button>Update</button><button value="Removed">Remove</button></form>':'']);
  return '<section class="panel"><h2>Team</h2><p class="helptext">Roles: <b>Owner</b> does everything. <b>Support</b> can answer tickets and write account notes. <b>Viewer</b> can look at everything but change nothing. Staff sign in with their own email.</p>'+
    table(['Email','Role','Granted',''],rows)+'</section>'+
    (can('staff')?'<section class="panel"><h2>Add a team member</h2><form class="row owner-staff"><label>Email<input name="email" type="email" required maxlength="254" placeholder="name@example.com" style="width:280px"></label><label>Role<select name="role"><option>Support</option><option>Viewer</option></select></label><button class="gold">Add to team</button></form></section>':readOnly('the team'));
}
function ownerAudit(){
  const v=ownerView;
  const sel=(label,key,items)=>'<label>'+label+'<select data-owner-input="'+key+'">'+['All',...items].map(x=>'<option '+(x===v[key]?'selected':'')+'>'+esc(x)+'</option>').join('')+'</select></label>';
  const csv='/api/admin'+ownerQuery('Audit log').replace(/&?page=\d+/,'')+'&format=csv';
  return '<section class="panel"><div class="head"><h2>Audit log</h2><a class="btn" href="'+esc(csv)+'" download>'+icon('transactions')+' Export CSV</a></div>'+
    '<p class="helptext">Every staff action on deposits, withdrawals, contracts, balances, settings, support and the system, plus account deletions, newest first. The export includes every entry that matches the filters (up to 10,000).</p>'+
    '<div class="owner-filters">'+sel('Area','auditArea',['Deposits','Withdrawals','Contracts','Accounts','Support','Team','Settings','System'])+sel('Actor','auditActor',owner.actors)+
    '<label>From<input type="date" data-owner-input="auditFrom" value="'+esc(v.auditFrom)+'"></label><label>Through<input type="date" data-owner-input="auditTo" value="'+esc(v.auditTo)+'"></label>'+
    search('auditQuery','Account, reason, reference…')+'<button type="button" data-owner-reset>Clear</button></div>'+
    list(['Time','Actor','Action','Account','DOGE','Details'],owner.rows.map(x=>[time(x.at),esc(x.actor_email||'—'),'<b>'+esc(x.action)+'</b><small class="admin-id">'+esc(x.area)+' · '+short(x.target)+'</small>',x.account?accountLink(x.account,x.account_email):'—',x.amount==null?'—':amountTag(x.amount),'<span class="wrapcell">'+esc(x.detail||'')+'</span>']),'No audit entries match these filters.')+
    pager(owner,'entries')+'</section>';
}
function paymentSwitch(label,name,value,hint){
  return '<label>'+label+'<select name="'+name+'"><option value="1" '+(value?'selected':'')+'>On</option><option value="0" '+(value?'':'selected')+'>Off</option></select><small>'+hint+'</small></label>';
}
function ownerSocialSettings(){
  const social=owner.social;
  const fields=socialPlatforms.map(({name})=>{
    const key=name.toLowerCase();
    return '<label>'+name+' URL<input type="url" name="'+key+'" maxlength="2048" value="'+esc(social[key])+'"'+(can('settings')?'':' readonly')+'></label>';
  }).join('');
  return '<section class="panel"><h2>Social media</h2><form class="form owner-social" data-revision="'+social.revision+'"><p>Enter your official links. Leave a field blank to hide it from the footer.</p>'+fields+
    (can('settings')?'<button class="gold">Save social links</button>':'')+'</form></section>';
}
function ownerSettings(){
  const t=owner.terms,field=(label,name,value,attrs,help)=>'<label>'+label+'<input name="'+name+'" type="number" required value="'+value+'" '+attrs+'>'+(help?'<small>'+help+'</small>':'')+'</label>';
  const r=owner.rate,p=owner.poll;
  return (can('settings')?'':readOnly('settings'))+ownerSocialSettings()+'<div class="split"><section class="panel"><h2>Mining terms &amp; limits</h2><form class="form owner-settings"'+(can('settings')?'':' inert')+'>'+
    '<label>Reward mode<select name="mode"><option value="fixed" '+(t.mode==='fixed'?'selected':'')+'>A · Fixed contract rate</option><option value="network" '+(t.mode==='network'?'selected':'')+'>B · Verified network estimate</option></select></label>'+
    field('DOGE per MH/s','price',t.price/1e6,'min=".000001" step=".000001"')+field('Contract days','days',t.days,'min="1" max="36500"')+
    field('Fixed DOGE per MH/s per day','daily',t.daily/1e6,'min="0" step=".000001"','Used in fixed mode')+field('Referral commission (%)','commission',t.commission/100,'min="0" max="100" step=".01"')+
    '<label>Reward credit period<select name="credit">'+Object.entries(creditLabels).map(([m,l])=>'<option value="'+m+'" '+(Number(m)===(t.credit||60)?'selected':'')+'>'+l+(m==='1440'?' (00:00 UTC)':'')+'</option>').join('')+'</select><small>How often mining earnings are written to the ledger. Balances still update live, and withdrawals settle in full.</small></label>'+
    field('Network refresh interval (minutes)','minutes',t.minutes,'min="1" max="1440"','Used in network mode')+
    '<fieldset class="limits"><legend>Limits &amp; security</legend>'+
    field('Sign-in codes per email per hour','otp_hour',t.otp_hour,'min="1" max="100"','A network address may request four times this')+
    ((snap.livePayments||snap.depositPreview)?'':field('Pending simulated deposit requests per account','pending_deposits',t.pending_deposits,'min="1" max="100"'))+
    ((snap.livePayments||snap.depositPreview)?paymentSwitch('Issue new deposit addresses','issue_addresses',t.issue_addresses,'Existing addresses and QR codes stay available. Payments to them continue to credit.'):'')+
    paymentSwitch('Accept new withdrawal requests','withdrawals_open',t.withdrawals_open,'Pending requests can still be reviewed. Approved payouts continue processing.')+
    ((snap.livePayments||snap.depositPreview)?field('Automatic approval limit (DOGE)','auto_withdraw_limit',t.auto_withdraw_limit/1e6,'min="0" max="1000000" step=".000001"','0 requires manual approval. New requests up to and including this amount qualify in Core mode.')+
      field('Maximum withdrawals per transaction','payout_batch_size',t.payout_batch_size,'min="1" max="100" step="1"','The next wallet poll sends available approvals, even when fewer than this number are ready.'):'')+
    field('Minimum withdrawal (DOGE)','min_withdraw',t.min_withdraw/1e6,'min="0" step=".000001"')+
    field('Withdrawal limit per 24 hours (DOGE)','daily_withdraw',t.daily_withdraw/1e6,'min=".000001" step=".000001"')+
    field('Stay signed in for (days)','session_days',t.session_days,'min="1" max="365"','Counted from the last visit; applies at the next sign-in or refresh')+
    (snap.livePayments?'<p><b>Dogecoin Core payments</b><br>Deposits credit automatically after '+esc(snap.confirmations)+' confirmations. The owner approves or declines pending payouts in Withdrawals.</p>':snap.depositPreview?'':'<label>Simulated deposit requests<select name="deposits_open"><option value="1" '+(t.deposits_open?'selected':'')+'>On: users can request simulated deposits</option><option value="0" '+(t.deposits_open?'':'selected')+'>Off: deposit requests are paused</option></select><small>Turning this off hides the deposit form for everyone. Requests already waiting can still be confirmed, and existing contracts keep mining.</small></label>')+
    '<label>Wallet sign-in (Dogecoin address)<select name="wallet_login"><option value="1" '+(t.wallet_login?'selected':'')+'>On: visitors can sign up with a Dogecoin address</option><option value="0" '+(t.wallet_login?'':'selected')+'>Off: email accounts only</option></select><small>A wallet account is a normal account whose sign-up address is its permanent withdrawal address. Turning this off stops new wallet sign-ins; existing sessions keep working.</small></label>'+
    '<label>Require signed message for wallet sign-in<select name="wallet_verify"><option value="0" '+(t.wallet_verify?'':'selected')+'>Off: the address alone signs in</option><option value="1" '+(t.wallet_verify?'selected':'')+'>On: users prove ownership by signing a message</option></select><small>When on, wallet users sign a one-time message in their Dogecoin wallet (Dogecoin Core: File → Sign message). Applies from the next sign-in.</small></label></fieldset>'+
    '<output class="purchase-preview" data-settings-preview>'+previewText(t.mode,t.price/1e6,t.days,t.daily/1e6)+'</output><button class="gold">Save mining settings</button><small style="display:block;margin-top:10px">New prices and terms apply to new purchases. Switching reward mode affects active contracts from the moment you save.</small></form></section>'+
    '<section class="panel"><h2>Reward feed</h2><div class="line">Mode <b>'+(t.mode==='fixed'?'Fixed contract rate':'Verified network estimate')+'</b></div>'+
    '<div class="line">Latest verified block <b>'+(r?.height?r.height+' · '+time(r.effective):'—')+'</b></div><div class="line">Sources <b>'+esc(r?.sources||'—')+'</b></div>'+
    '<div class="line">Rate valid until <b>'+(r?.expires?time(r.expires):'—')+'</b></div><div class="line">Feed status <b>'+(t.mode!=='network'?'Not used in fixed mode':p?.issue?'<span class="tag warn">'+esc(p.issue)+'</span>':'<span class="tag">Healthy</span>')+'</b></div>'+
    '<div class="line">Ledger credits <b>'+creditEvery(t)+' · next '+nextCredit(t)+'</b></div><div class="line">Owner account <b>'+esc(owner.owner.email)+'</b></div><div class="line">Settings revision <b>'+(t.revision||'Defaults')+'</b></div></section></div>'+
    '<section class="panel"><h2>Settings history</h2>'+list(['Revision','Changed','By','Mode','Price / MH/s','Days','Daily / MH/s','Referral','Refresh','Credits','Wallet sign-in','Request form','New addresses','New withdrawals','Auto limit (DOGE)','Batch size'],owner.settings.map(s=>['#'+s.revision,time(s.changed),esc(s.email||s.actor),esc(s.mode),money(s.price),s.days,money(s.daily),s.commission/100+'%',s.minutes+' min',creditEvery(s),s.wallet_login?(s.wallet_verify?'On · signed':'On'):'Off',s.deposits_open?'On':'Paused',s.issue_addresses?'On':'Paused',s.withdrawals_open?'On':'Paused',money(s.auto_withdraw_limit),s.payout_batch_size]),'Still using the default terms.')+'</section>';
}
function previewText(mode,price,days,daily){
  if(!(price>0&&days>0&&daily>=0))return '';
  const mh=100/price,total=mh*daily*days;
  return 'Example: 100 DOGE buys '+formatHash(mh)+' → '+(mh*daily).toFixed(6)+' DOGE per day, '+total.toFixed(6)+' DOGE over '+days+' days'+(mode==='fixed'?' ('+total.toFixed(2)+'% of the deposit returned)':' at fixed rates');
}
function nodePanel(){
  const node=owner.node;
  if(!node)return '<section class="panel"><h2>Dogecoin Core</h2><p>Node payments are disabled in this environment.</p></section>';
  const header='<section class="panel"><div class="head"><h2>Dogecoin Core</h2><button type="button" data-node-check>Check now</button></div>';
  const checked='<p class="helptext">Last checked '+time(node.checked)+'</p></section>';
  if(!node.reachable)return header+'<p class="tag warn">RPC unavailable</p><p>Check the node service, RPC address and credentials.</p>'+checked;
  return header+'<p class="tag">Online</p>'+list(['Network','Chain','Blocks / headers','Pruning','Wallet'],
    [[esc(node.network),esc(node.state),esc(node.blocks)+' / '+esc(node.headers),node.pruned?'On':'Off',esc(node.wallet)]],'')+checked;
}
function ownerSystem(){
  const sec=owner.security;
  const onoff=(on,yes,no)=>on?'<span class="tag">'+yes+'</span>':'<span class="tag warn">'+no+'</span>';
  return '<h1 class="sr-only">System</h1>'+nodePanel()+errorsPanel()+'<div class="split">'+emailPanel()+
    '<section class="panel"><h2>Security</h2>'+
    '<div class="line">Bot check on sign-in (Cloudflare Turnstile) <b>'+onoff(sec.turnstile,'On','Off · set TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY')+'</b></div>'+
    '<div class="line">External job trigger <b>'+(sec.jobSecret?'<span class="tag">Protected by DOGEMINE_JOB_SECRET</span>':'<span class="tag muted">Disabled</span>')+'</b></div>'+
    '<div class="line">Platform identity headers <b>'+(sec.platformIdentity?'<span class="tag warn">Trusted</span>':'<span class="tag">Ignored</span>')+'</b></div>'+
    '<div class="line">Accounts deleted by their owners <b>'+sec.deletions+'</b></div>'+
    '<p class="helptext">Security headers (content security policy, HSTS, frame blocking) are added to every response automatically.</p></section></div>'+
    jobsPanel()+backupPanel();
}
function errorsPanel(){
  const e=owner.errors;
  const src={server:'Server',browser:'Browser',job:'Background job'};
  return '<section class="panel"><div class="head"><h2>Errors</h2>'+(owner.errors24?'<span class="tag warn">'+plural(owner.errors24,'error')+' in 24 h</span>':'<span class="tag">None in 24 h</span>')+'</div>'+
    '<p class="helptext">Unexpected failures on the server, in background jobs and in visitors\' browsers. Repeats of the same error within an hour are counted on one row. Users only ever see a short generic message. Kept for 30 days.</p>'+
    list(['Last seen','Where','Message','Times'],e.map(x=>[ago(x.last_at)+'<small class="admin-id">first '+time(x.first_at)+'</small>',esc(src[x.source]||x.source)+'<small class="admin-id wrapcell">'+esc(x.route||'')+'</small>','<span class="wrapcell">'+esc(x.message)+'</span>'+(x.detail?'<details><summary>Details</summary><pre class="code">'+esc(x.detail)+'</pre></details>':''),x.count]),'No errors recorded.')+'</section>';
}
function emailPanel(){
  const m=owner.email;
  const status=m.configured?'<span class="tag">Connected · '+esc(m.provider)+'</span>':'<span class="tag warn">Not configured</span>';
  return '<section class="panel"><div class="head"><h2>Email</h2>'+(can('settings')&&m.configured?'<button type="button" class="gold" data-owner-email-test>Send test email</button>':'')+'</div>'+
    '<p class="helptext">Users get an email for each notification (they can turn this off on their Account page). Sign-in codes are sent separately by Supabase through its SMTP settings. Setup steps: <b>docs/email-setup.md</b> in the project.</p>'+
    '<div class="line">Status <b>'+status+'</b></div><div class="line">Sender <b>'+esc(m.from||'—')+'</b></div><div class="line">Links point to <b>'+esc(m.site||'— (set DOGEMINE_SITE_URL)')+'</b></div>'+
    '<div class="line">Last 24 hours <b>'+m.sent24+' sent · '+(m.failed24?'<span class="tag warn">'+m.failed24+' failed</span>':'0 failed')+' · '+m.pending+' waiting</b></div>'+
    (m.log.length?'<details><summary>Recent emails</summary>'+table(['When','To','Subject','Result'],m.log.map(x=>[time(x.at),esc(x.recipient),esc(x.subject),x.ok?'<span class="tag">Sent</span>':'<span class="flag">'+esc(x.detail||'Failed')+'</span>']))+'</details>':'')+'</section>';
}
function jobsPanel(){
  const jobs=owner.jobs||[],last=jobs[0],detail=j=>{try{const d=JSON.parse(j.detail||'{}');return d.error?'<span class="flag">'+esc(d.error)+'</span>':(d.rewards??0)+' reward credits · '+(d.sessionsRemoved??0)+' expired sessions removed'+(d.summaries?' · daily summary sent':'')+(d.emailsSent?' · '+d.emailsSent+' emails sent':'')+(d.emailsFailed?' · '+d.emailsFailed+' emails failed':'')+(d.backup?' · backup stored':'')+(d.backupError?' · <span class="flag">backup failed</span>':'')}catch{return ''}};
  return '<section class="panel"><div class="head"><h2>Background jobs</h2>'+(can('jobs')?'<button type="button" class="gold" data-owner-jobs>Run now</button>':'')+'</div>'+
    '<p class="helptext">Credits mining rewards, refreshes the network rate, removes expired sessions and old error records, emails notifications, sends staff a daily summary and stores the daily backup. Runs on a schedule (cron) in production and every few minutes in local development.</p>'+
    '<div class="line">Last run <b>'+(last?ago(last.started)+' · '+(last.ok?'<span class="tag">OK</span>':'<span class="tag warn">Failed</span>'):'Never')+'</b></div>'+
    (jobs.length?'<details><summary>Recent runs</summary>'+table(['Started','Trigger','Took','Result'],jobs.map(j=>[time(j.started),esc(j.source),j.finished?((j.finished-j.started)/1000).toFixed(1)+' s':'—',detail(j)]))+'</details>':'')+'</section>';
}
function backupPanel(){
  if(!can('backup'))return '';
  const b=(owner.backups||[]).filter(x=>x.rows>=0),auto=owner.autoBackups,last=auto.runs[0];
  const kb=n=>n>=1048576?(n/1048576).toFixed(1)+' MB':Math.max(1,Math.round(n/1024))+' KB';
  return '<section class="panel"><div class="head"><h2>Backups</h2><a class="btn gold" href="/api/admin/backup" data-owner-backup>Download backup now</a></div>'+
    '<p class="helptext">A JSON copy of every account, ledger entry, contract, request, ticket and setting. Sign-in sessions are never included. Keep downloaded backups somewhere private.</p>'+
    '<h3>Automatic daily backups</h3>'+
    (auto.configured?'<div class="line">Status <b><span class="tag">On</span> · one copy a day, kept '+auto.keepDays+' days</b></div><div class="line">Last automatic backup <b>'+(last?(last.ok?time(last.at)+' · '+last.rows+' rows':'<span class="flag">Failed: '+esc(last.detail||'unknown error')+'</span>'):'Not yet; the next background job run makes one')+'</b></div>'+
      (auto.stored.length?'<details><summary>Stored copies ('+auto.stored.length+')</summary>'+table(['Day','Size',''],auto.stored.map(o=>[esc(o.key.slice(16,26)),kb(o.size),'<a href="/api/admin/backup?key='+encodeURIComponent(o.key)+'" download>Download</a>']))+'</details>':'')
      :'<div class="line">Status <b><span class="tag warn">Off</span></b></div><p class="helptext">Connect a Cloudflare R2 bucket as <code>BACKUPS</code> to store a copy every day automatically (see README, “Automatic backups”).</p>')+
    '<h3>Manual downloads</h3><div class="line">Last download <b>'+(b[0]?ago(b[0].at)+' by '+esc(b[0].email||'')+' · '+b[0].rows+' rows':'Never')+'</b></div>'+
    '<details><summary>Rehearse a restore</summary><p class="helptext">On your computer, in the project folder:</p><pre class="code">npm run restore -- ~/Downloads/dogemine-backup-….json</pre><p class="helptext">It rebuilds a separate database from the backup, checks every table, balance and link, and prints how to browse it. Your live data is never touched.</p></details></section>';
}
function settingsPreview(form){
  const out=form.querySelector('[data-settings-preview]'),el=form.elements;
  if(out)out.textContent=previewText(el.mode.value,Number(el.price.value),Number(el.days.value),Number(el.daily.value));
}

// ── Page entry point (called from render() in mining-account.js) ────────
function ownerConsole(rest){
  const section=OWNER_SECTIONS.find(s=>slug(s)===(rest[0]||'overview'))||'Overview',sub=rest[1]?decodeURIComponent(rest[1]):'';
  ownerSection=section;ownerSub=sub;
  const query=ownerQuery(section,sub);
  if((ownerStale||ownerKey!==query)&&ownerLoading!==query)loadOwner(query);
  const counts=owner?.counts?{Deposits:owner.counts.deposits,Withdrawals:owner.counts.withdrawals,Support:owner.counts.tickets}:{};
  const roleChip=owner&&owner.role!=='Owner'?'<span class="sample">Signed in as '+esc(owner.role)+'</span>':'';
  const nav='<nav class="owner-nav" aria-label="Owner console">'+OWNER_SECTIONS.map(s=>'<a href="#admin/'+slug(s)+'"'+(s===section?' aria-current="page"':'')+'>'+s+(counts[s]?'<span class="count" aria-label="'+counts[s]+' waiting">'+counts[s]+'</span>':'')+'</a>').join('')+roleChip+'</nav>';
  // Show the last page of this section while a new page/filter loads; show "Loading" when switching section or record.
  const want=query.match(/view=([a-z-]+)/)[1],same=owner&&owner.view===want&&(!sub||ownerKey===query);
  if(!same)return nav+'<section class="panel" aria-busy="true"><p class="history-empty">Loading owner console…</p></section>';
  const body={Overview:ownerOverview,Accounts:()=>ownerAccounts(sub),Deposits:ownerDeposits,Withdrawals:ownerWithdrawals,Contracts:ownerContracts,Support:()=>ownerSupport(sub),Team:ownerTeam,'Audit log':ownerAudit,Settings:ownerSettings,System:ownerSystem}[section];
  return nav+'<div class="owner-body"'+(ownerLoading?' aria-busy="true"':'')+'>'+body()+'</div>';
}

// ── Events ───────────────────────────────────────────────────────────────
const resetPage=()=>{ownerView.page[ownerSection]=0};
app.addEventListener('click',e=>{
  const f=e.target.closest('[data-owner-filter]');
  if(f){const k=f.dataset.ownerFilter,v=f.dataset.value;ownerView[k]=k==='flow'?parseInt(v):v;resetPage();render();return}
  const p=e.target.closest('[data-owner-page]');if(p){ownerView.page[ownerSection]=Math.max(0,(ownerView.page[ownerSection]||0)+Number(p.dataset.ownerPage));render();app.querySelector('.owner-nav')?.scrollIntoView({block:'nearest'});return}
  if(e.target.closest('[data-owner-backup]')){setTimeout(()=>{ownerStale=true;render()},1500);return}
  const et=e.target.closest('[data-owner-email-test]');if(et){et.disabled=true;ownerSend('/api/admin/email-test',{id:crypto.randomUUID()},'Test email sent to '+owner.owner.email).then(()=>{et.disabled=false});return}
  if(e.target.matches('[data-payout-page]')){
    for(const box of app.querySelectorAll('[data-payout-id]'))box.checked=e.target.checked;
    return;
  }
  const approve=e.target.closest('[data-approve-selected]');
  if(approve){
    const ids=Array.from(app.querySelectorAll('[data-payout-id]:checked'),box=>box.dataset.payoutId);
    if(!ids.length)return note('Select at least one pending withdrawal.');
    const sum=owner.rows.filter(row=>ids.includes(row.id)).reduce((total,row)=>total+row.amount,0);
    if(!confirm('Approve '+ids.length+' withdrawals totaling '+money(sum)+' DOGE for payment?'))return;
    approve.disabled=true;
    ownerSend('/api/mining/review',{id:crypto.randomUUID(),action:'Approve selected',withdrawals:ids},'Selected withdrawals approved').finally(()=>{approve.disabled=false});
    return;
  }
  if(e.target.closest('[data-node-check]')){if(!ownerLoading)loadOwner(ownerQuery('System',''));return}
  const jb=e.target.closest('[data-owner-jobs]');if(jb){jb.disabled=true;ownerSend('/api/admin/jobs',{id:crypto.randomUUID()},'Background jobs finished').then(()=>{jb.disabled=false});return}
  if(e.target.closest('[data-owner-reset]')){Object.assign(ownerView,{auditArea:'All',auditActor:'All',auditQuery:'',auditFrom:'',auditTo:''});resetPage();render()}
});
app.addEventListener('input',e=>{
  const k=e.target.dataset.ownerInput;
  // Searches go to the server, so wait for a pause in typing.
  if(k&&e.target.type==='search'){ownerView[k]=e.target.value;resetPage();clearTimeout(ownerTimer);ownerTimer=setTimeout(()=>keepFocus(render),300)}
  const form=e.target.closest('.owner-settings');if(form)settingsPreview(form);
});
app.addEventListener('change',e=>{
  const k=e.target.dataset.ownerInput;
  if(k&&e.target.type!=='search'){ownerView[k]=e.target.value;resetPage();render()}
  if(e.target.name==='action'&&e.target.closest('.owner-contract')){const lock=e.target.closest('form').querySelector('[data-lock]');if(lock)lock.hidden=e.target.value!=='Lock'}
});
app.addEventListener('submit',async e=>{
  const f=e.target,el=f.elements,button=e.submitter||f.querySelector('button');
  const lock=()=>f.querySelectorAll('button').forEach(b=>b.disabled=true),unlock=()=>f.querySelectorAll('button').forEach(b=>b.disabled=false);
  if(f.classList.contains('owner-review')){
    const action=button.value,receipt=el.receipt?.value.trim()||'';
    if(action==='Paid'&&!snap.livePayments&&!receipt)return note('Enter the payment reference first.');
    lock();if(!await ownerSend('/api/mining/review',{id:f.dataset.id,action,receipt},action==='Confirm'?'Deposit confirmed · contract started':'Withdrawal '+(action==='Paid'?(snap.livePayments?'approved':'marked paid'):'declined')))unlock();
  }else if(f.classList.contains('owner-contract')){
    const action=el.action.value,reason=el.reason.value.trim(),days=action==='Lock'?Number(el.days.value):null;
    if(action==='Delete'&&!confirm('Retire this contract permanently? Its ledger history is kept.'))return;
    lock();if(!await ownerSend('/api/mining/contract',{id:crypto.randomUUID(),contract:f.dataset.id,version:Number(f.dataset.version),action,days,reason},'Contract updated'))unlock();
  }else if(f.classList.contains('owner-adjust')){
    const amount=el.amount.value.trim(),reason=el.reason.value.trim();
    if(amount.startsWith('-')&&!confirm('Deduct '+amount.slice(1)+' DOGE from this account?'))return;
    lock();if(!await ownerSend('/api/admin/adjust',{id:key('adjust:'+f.dataset.account,{amount,reason}),account:f.dataset.account,amount,reason},'Balance adjustment recorded'))unlock();
  }else if(f.classList.contains('owner-ticket')){
    const action=button.value,body=el.body.value.trim();
    if(action==='Reply'&&!body)return note('Write a reply first.');
    lock();if(!await ownerSend('/api/admin/support',{id:crypto.randomUUID(),ticket:f.dataset.id,action,body},action==='Reply'?'Reply sent':'Ticket '+(action==='Close'?'closed':'reopened')))unlock();
  }else if(f.classList.contains('owner-status')){
    const status=f.dataset.status,reason=el.reason.value.trim();
    if(status==='Frozen'&&!confirm('Freeze this account? Deposits and withdrawals will be blocked and the user will see your reason.'))return;
    lock();if(!await ownerSend('/api/admin/status',{id:key('status:'+f.dataset.account,{status,reason}),account:f.dataset.account,status,reason},status==='Frozen'?'Account frozen':'Account unfrozen'))unlock();
  }else if(f.classList.contains('owner-note')){
    const body=el.body.value.trim();
    lock();if(!await ownerSend('/api/admin/note',{id:key('note:'+f.dataset.account,{body}),account:f.dataset.account,body},'Note added'))unlock();
  }else if(f.classList.contains('owner-staff')){
    const email=f.dataset.email||el.email.value.trim(),role=button.value==='Removed'?'Removed':el.role.value;
    if(role==='Removed'&&!confirm('Remove '+email+' from the team?'))return;
    lock();if(!await ownerSend('/api/admin/staff',{id:crypto.randomUUID(),email,role},role==='Removed'?'Removed from team':email+' is now '+role))unlock();
  }else if(f.classList.contains('owner-social')){
    const body={...Object.fromEntries(new FormData(f)),revision:Number(f.dataset.revision),id:crypto.randomUUID()};
    lock();if(!await ownerSend('/api/admin/social',body,'Social links saved'))unlock();
  }else if(f.classList.contains('owner-settings')){
    const body={id:crypto.randomUUID(),revision:owner.terms.revision,mode:el.mode.value};
    body.credit=Number(el.credit.value);body.wallet_login=Number(el.wallet_login.value);body.wallet_verify=Number(el.wallet_verify.value);if(el.deposits_open)body.deposits_open=Number(el.deposits_open.value);
    if(el.auto_withdraw_limit)body.auto_withdraw_limit=Math.round(Number(el.auto_withdraw_limit.value)*1e6);
    if(el.payout_batch_size)body.payout_batch_size=Number(el.payout_batch_size.value);
    if(el.issue_addresses)body.issue_addresses=Number(el.issue_addresses.value);
    body.withdrawals_open=Number(el.withdrawals_open.value);
    if(el.pending_deposits)body.pending_deposits=Number(el.pending_deposits.value);
    for(const k of ['minutes','price','days','daily','commission','otp_hour','min_withdraw','daily_withdraw','session_days'])body[k]=Math.round(Number(el[k].value)*(['price','daily','min_withdraw','daily_withdraw'].includes(k)?1e6:k==='commission'?100:1));
    lock();if(!await ownerSend('/api/mining/settings',body,'Mining settings saved'))unlock();
  }
});

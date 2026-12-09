import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {sharedMining} from '../worker/mining.mjs';
import {adminApi,supportApi} from '../worker/admin.mjs';

function setup(){
  const sql=new DatabaseSync(':memory:');
  for(const {tag} of JSON.parse(readFileSync('drizzle/meta/_journal.json','utf8')).entries)sql.exec(readFileSync('drizzle/'+tag+'.sql','utf8'));
  const DB={prepare(q){return {bind(...args){const s=sql.prepare(q);return {first:()=>s.get(...args),all:()=>({results:s.all(...args)}),run:()=>s.run(...args)}}}},batch(ops){sql.exec('BEGIN');try{for(const op of ops)op.run();sql.exec('COMMIT')}catch(e){sql.exec('ROLLBACK');throw e}}};
  for(const id of ['a','b','owner'])sql.prepare('INSERT INTO accounts(id,email,created_at) VALUES(?,?,0)').run(id,id+'@example.test');
  const env={DB,DOGEMINE_OWNER_EMAIL:'owner@example.test'};let now=Math.floor(Date.now()/3600000)*3600000;
  const call=(fn,base)=>(id,path='',body,query='')=>fn(new Request('https://example.test'+base+path+query,{method:body?'POST':'GET',body:body&&JSON.stringify(body)}),env,{id,email:id+'@example.test'},base+path,now);
  return {sql,mining:call(sharedMining,'/api/mining'),admin:call(adminApi,'/api/admin'),support:call(supportApi,'/api/support'),tick:ms=>now+=ms};
}
const uuid=()=>crypto.randomUUID();

test('owner console is owner-only and reports accounts, queue and audit history',async()=>{
  const {mining,admin,tick}=setup();
  assert.equal((await admin('a')).status,403);
  assert.equal((await admin('a','/adjust',{id:uuid(),account:'a',amount:'5',reason:'x'})).status,403);
  const dep={id:uuid(),amount:'100'};await mining('a','/deposit',dep);
  await mining('owner','/review',{id:dep.id,action:'Confirm'});
  tick(86400000);
  const get=async q=>(await (await admin('owner','',null,q)).json());
  const overview=await get('');assert.equal(overview.view,'overview');assert.equal(overview.kpis.accounts,3);assert.equal(overview.contracts.running,1);
  assert.equal(overview.recentAudit[0].action,'Deposit confirmed');
  assert.equal((await get('?view=accounts')).total,3);
  const contracts=await get('?view=contracts');assert.equal(contracts.total,1);assert.equal(contracts.rows[0].email,'a@example.test');assert.equal(contracts.rows[0].state,'Mining');
  assert.equal((await get('?view=account&id=a')).account.balance,285000,'the account page settles that account before reporting its balance');
  const audit=await get('?view=audit');
  assert.equal(audit.rows[0].action,'Deposit confirmed');assert.equal(audit.rows[0].actor_email,'owner@example.test');assert.equal(audit.rows[0].account_email,'a@example.test');
});

test('balance adjustments are audited, idempotent and cannot overdraw',async()=>{
  const {admin,tick}=setup();
  const credit={id:uuid(),account:'a',amount:'2.5',reason:'Goodwill credit'};
  for(let i=0;i<2;i++)assert.equal((await admin('owner','/adjust',credit)).status,200);
  assert.equal((await admin('owner','/adjust',{id:uuid(),account:'a',amount:'-3',reason:'Too much'})).status,409);
  assert.equal((await admin('owner','/adjust',{id:uuid(),account:'a',amount:'0',reason:'Nothing'})).status,400);
  tick(1000);assert.equal((await admin('owner','/adjust',{id:uuid(),account:'a',amount:'-1',reason:'Correction'})).status,200);
  const view=await (await admin('owner','',null,'?view=account&id=a')).json();
  assert.equal(view.account.balance,1500000);
  assert.equal(view.ledger.length,2);
  const audit=await (await admin('owner','',null,'?view=audit&area=Accounts')).json();
  assert.deepEqual(audit.rows.filter(x=>x.action==='Balance adjustment').map(x=>x.amount),[-1000000,2500000]);
});

test('support tickets flow between users and the owner and stay private',async()=>{
  const {support,admin,mining,tick}=setup();
  const t={id:uuid(),subject:'Deposit not showing',category:'Deposit',body:'I requested 10 DOGE.'};
  for(let i=0;i<2;i++)assert.equal((await support('a','/ticket',t)).status,200);
  assert.equal((await support('a','/ticket',{...t,id:uuid(),category:'Nope'})).status,400);
  let mine=await (await support('a')).json();
  assert.equal(mine.tickets.length,1);assert.equal(mine.tickets[0].messages.length,1);assert.equal(mine.tickets[0].status,'Open');
  assert.equal((await (await support('b')).json()).tickets.length,0,'other users cannot see the ticket');
  assert.equal((await support('b','/reply',{id:uuid(),ticket:t.id,body:'hi'})).status,404);
  assert.equal((await admin('a','/support',{id:uuid(),ticket:t.id,action:'Reply',body:'x'})).status,403);
  tick(1000);const r={id:uuid(),ticket:t.id,action:'Reply',body:'Confirmed now.'};
  for(let i=0;i<2;i++)assert.equal((await admin('owner','/support',r)).status,200);
  assert.equal((await (await mining('a')).json()).support.answered,1);
  mine=await (await support('a')).json();
  assert.equal(mine.tickets[0].status,'Answered');assert.equal(mine.tickets[0].messages.length,2);assert.equal(mine.tickets[0].messages[1].staff,1);
  tick(1000);await support('a','/reply',{id:uuid(),ticket:t.id,body:'Thanks!'});
  assert.equal((await (await support('a')).json()).tickets[0].status,'Open');
  tick(1000);assert.equal((await admin('owner','/support',{id:uuid(),ticket:t.id,action:'Close'})).status,200);
  assert.equal((await admin('owner','/support',{id:uuid(),ticket:t.id,action:'Close'})).status,409);
  const view=await (await admin('owner','',null,'?view=support&ticket='+t.id)).json();
  assert.equal(view.ticket.status,'Closed');assert.equal(view.thread.length,4);
  assert.equal((await (await admin('owner','',null,'?view=support')).json()).total,0,'closed tickets leave the "needs reply" list');
  assert.equal((await (await admin('owner','',null,'?view=support&filter=Closed')).json()).total,1);
  const audit=await (await admin('owner','',null,'?view=audit&area=Support')).json();
  assert.deepEqual(audit.rows.map(x=>x.action),['Ticket closed','Support reply']);
});

test('users can hold at most five open tickets',async()=>{
  const {support}=setup();
  for(let i=0;i<5;i++)assert.equal((await support('a','/ticket',{id:uuid(),subject:'Q'+i,category:'Other',body:'?'})).status,200);
  assert.equal((await support('a','/ticket',{id:uuid(),subject:'Q6',category:'Other',body:'?'})).status,429);
});

test('mining rewards reach the ledger once per credit period, and withdrawals settle in full',async()=>{
  const {mining,tick}=setup();const H=3600000;
  const dep={id:uuid(),amount:'1000'};await mining('a','/deposit',dep);await mining('owner','/review',{id:dep.id,action:'Confirm'});
  const rewards=async()=>(await (await mining('a')).json()).ledger.filter(x=>x.description==='Mining reward');
  // 1000 MH/s × 0.00285 DOGE/day = 2.85 DOGE/day = 118750 micro-DOGE per hour
  tick(30*60000);for(let i=0;i<5;i++)await mining('a');
  assert.equal((await rewards()).length,0,'no entry before the first hourly boundary');
  tick(30*60000);for(let i=0;i<5;i++)await mining('a');
  let r=await rewards();assert.equal(r.length,1,'repeated loads inside one hour add one entry');assert.equal(r[0].amount_micro,118750);
  tick(3*H+30*60000);
  const w={id:uuid(),amount:'0.1',address:'DDogepartyxxxxxxxxxxxxxxxxxxw1dfzr'};
  assert.equal((await mining('a','/withdraw',w)).status,200);
  r=await rewards();assert.equal(r.length,2,'withdrawal settles everything up to the request');assert.equal(r[0].amount_micro,415625);
  tick(10*60000);await mining('a');assert.equal((await rewards()).length,2);
  tick(20*60000);await mining('a');r=await rewards();assert.equal(r.length,3);assert.equal(r[0].amount_micro,59375);
  assert.equal(r.reduce((n,x)=>n+x.amount_micro,0),593750,'five hours of rewards in total, nothing lost or doubled');
  assert.equal(r[0].created_at%H,0,'entries are stamped with their boundary time');
  // The owner can change the period; invalid periods are refused
  const terms=(await (await mining('owner')).json()).terms;assert.equal(terms.credit,60);
  const base={mode:'fixed',minutes:20,price:1000000,days:365,daily:2850,commission:500,revision:terms.revision};
  assert.equal((await mining('owner','/settings',{...base,id:uuid(),credit:45})).status,400);
  assert.equal((await mining('owner','/settings',{...base,id:uuid(),credit:1440})).status,200);
  const midnight=Math.floor(tick(0)/86400000)*86400000+86400000;
  tick(midnight-1-tick(0));await mining('a');assert.equal((await rewards()).length,3,'daily credits wait for the next UTC midnight');
  tick(1);await mining('a');r=await rewards();assert.equal(r.length,4);assert.equal(r[0].created_at,midnight);
});

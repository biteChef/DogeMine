import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sharedMining} from '../worker/mining.mjs';
test('shared deposits, referrals, offline accrual and payout reviews are scoped and idempotent',async()=>{
 const sql=new DatabaseSync(':memory:');
 for(const name of ['0000_shared_accounts','0001_shared_mining','0002_mining_rates','0003_contract_actions','0004_admin_support','0005_reward_credit_period','0006_operations','0007_wallet_login','0008_wallet_accounts','0009_email_notifications','0010_hardening','0011_deposit_switch','0012_core_wallet','0013_account_addresses','0014_payment_controls','0015_batch_payouts','0016_social_links','0017_balance_purchases'])sql.exec(readFileSync('drizzle/'+name+'.sql','utf8'));
 const DB={prepare(q){return {bind(...args){const s=sql.prepare(q);return {first:()=>s.get(...args),all:()=>({results:s.all(...args)}),run:()=>s.run(...args)}}}},batch(ops){sql.exec('BEGIN');try{for(const op of ops)op.run();sql.exec('COMMIT')}catch(e){sql.exec('ROLLBACK');throw e}}};
 for(const id of ['a','b','owner'])sql.prepare('INSERT INTO accounts(id,email,created_at) VALUES(?,?,0)').run(id,id+'@example.test');
 const env={DB,DOGEMINE_OWNER_EMAIL:'owner@example.test'},start=Math.floor(Date.now()/3600000)*3600000;let now=start;// on the hour: rewards credit hourly
 const api=(id,path='',body)=>sharedMining(new Request('https://example.test',{method:body?'POST':'GET',body:body&&JSON.stringify(body)}),env,{id,email:id+'@example.test'},'/api/mining'+path,now);
 const deposit={id:crypto.randomUUID(),amount:'100',sponsor:'b'};
 for(let i=0;i<2;i++)assert.equal((await api('a','/deposit',deposit)).status,200);
 const review={id:deposit.id,action:'Confirm'};
 assert.equal((await api('a','/review',review)).status,403);
 for(let i=0;i<2;i++)assert.equal((await api('owner','/review',review)).status,200);
 assert.equal((await (await api('b')).json()).balance,5000000);
 now+=86400000;
 const view=await (await api('a')).json();
 assert.equal(view.contracts.length,1);assert.equal(view.balance,285000);
 const w={id:crypto.randomUUID(),amount:'0.2',address:'DDogepartyxxxxxxxxxxxxxxxxxxw1dfzr'};
 for(let i=0;i<2;i++)assert.equal((await api('a','/withdraw',w)).status,200);
 assert.equal((await api('a','/withdraw',{...w,id:crypto.randomUUID()})).status,409);
 for(let i=0;i<2;i++)assert.equal((await api('owner','/review',{id:w.id,action:'Declined'})).status,200);
 assert.equal((await (await api('a')).json()).balance,285000);
 const paid={...w,id:crypto.randomUUID()};await api('a','/withdraw',paid);
 for(let i=0;i<2;i++)assert.equal((await api('owner','/review',{id:paid.id,action:'Paid',receipt:'demo-123'})).status,200);
 assert.equal((await api('owner','/review',{id:paid.id,action:'Declined'})).status,409);
 assert.equal((await (await api('a')).json()).balance,85000);
 const action=async(name,extra={})=>{
   const c=(await (await api('a')).json()).contracts[0];
   const body={action:name,contract:deposit.id,version:c.version||0,reason:'Staging exercise',id:crypto.randomUUID(),...extra};
   assert.equal((await api('a','/contract',body)).status,403);
   assert.equal((await api('owner','/contract',body)).status,200);
   assert.equal((await api('owner','/contract',body)).status,200);
 };
 await action('Pause');now+=86400000;
 assert.equal((await (await api('a')).json()).balance,85000);
 await action('Release');await action('Hold');now+=2*86400000;await action('Release');
 assert.equal((await (await api('a')).json()).contracts[0].end,start+367*86400000);
 await action('Lock',{days:2});now+=3*86400000;
 assert.equal((await (await api('a')).json()).balance,370000);
 await action('Delete');now+=86400000;
 assert.equal((await (await api('a')).json()).balance,370000);
 const pending={...w,id:crypto.randomUUID()};await api('a','/withdraw',pending);
 const dir=mkdtempSync(join(tmpdir(),'dogemine-restore-'));
 try{
   const file=join(dir,'restore.db');sql.prepare('VACUUM INTO ?').run(file);
   const restored=new DatabaseSync(file);
   try{
     assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
     for(const table of ['accounts','mining_contracts','contract_actions','mining_deposits','mining_withdrawals','demo_ledger','mining_referrals']){
       const q='SELECT * FROM '+table+' ORDER BY rowid';
       assert.deepEqual(restored.prepare(q).all(),sql.prepare(q).all());
     }
     assert.equal(restored.prepare("SELECT SUM(amount_micro) AS available FROM demo_ledger WHERE account_id='a'").get().available,170000);
   }finally{restored.close()}
 }finally{rmSync(dir,{recursive:true,force:true})}
});

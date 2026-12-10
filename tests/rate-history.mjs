import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {settlement,verifiedBlock} from '../worker/rates.mjs';
test('offline settlement preserves fixed earnings, applies verified samples until expiry and resumes the contract rate',async()=>{
 const sql=new DatabaseSync(':memory:');
 for(const name of ['0000_shared_accounts','0001_shared_mining','0002_mining_rates','0003_contract_actions','0004_admin_support','0005_reward_credit_period','0006_operations','0007_wallet_login','0008_wallet_accounts','0009_email_notifications','0010_hardening','0011_deposit_switch','0012_core_wallet','0013_account_addresses','0014_payment_controls','0015_batch_payouts','0016_social_links','0017_balance_purchases'])sql.exec(readFileSync('drizzle/'+name+'.sql','utf8'));
 const day=86400000;
 sql.exec("INSERT INTO accounts(id,email,created_at) VALUES('u','u@example.com',0); INSERT INTO mining_deposits(id,owner,amount,created,confirmed,reviewer,sponsor,price,days,daily,commission) VALUES('d','u',1000000,0,NULL,NULL,NULL,1000000,365,1000,0); UPDATE mining_deposits SET confirmed=0");
 const setting=sql.prepare('INSERT INTO mining_settings(request_id,actor,changed,mode,minutes,price,days,daily,commission) VALUES(?,?,?,?,20,1000000,365,1000,0)');
 setting.run('one','owner',day,'network');
 sql.prepare("INSERT INTO mining_rates(effective,mode,rate,expires,revision) VALUES(?,'network',2000,?,1)").run(day*1.5,day*2.5);
 setting.run('two','owner',day*3,'fixed');
 const db={prepare(q){return {bind(...a){return {run:()=>sql.prepare(q).run(...a)}}}}};
 for(let i=0;i<2;i++)settlement(db,'u',day*4).run();
 assert.equal(sql.prepare('SELECT credited FROM mining_contracts').get().credited,4000);
 assert.equal(sql.prepare("SELECT count(*) AS n FROM demo_ledger WHERE description='Mining reward'").get().n,1);
});
test('one provider alone cannot establish a shared network rate',async()=>{
 const now=Date.now(),block={hash:'a'.repeat(64),bits:0x1d00ffff,height:1234,chain:'DOGE',network:'mainnet',processed:true,time:new Date(now).toISOString()};
 await assert.rejects(verifiedBlock(async url=>Response.json(url.includes('bitcore.io')?block:{}),now),/matching/);
 const sample=await verifiedBlock(async()=>Response.json(block),now);
 assert.equal(sample.hash,block.hash);assert.equal(sample.difficulty,1);
});

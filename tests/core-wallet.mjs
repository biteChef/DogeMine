import test from 'node:test';
import assert from 'node:assert/strict';
import {openCoreWallet,coreRpc} from '../scripts/core-wallet.mjs';
import {openDatabase} from '../scripts/node-runtime.mjs';

// Opt-in. Use only a disposable regtest node. This test generates blocks.
test('pruned Core settles an invoice and recovers a lost payout reply', {skip:!process.env.DOGE_REGTEST_URL}, async()=>{
  const rpc=coreRpc({...process.env,DOGE_RPC_URL:process.env.DOGE_REGTEST_URL});
  const chain=await rpc('getblockchaininfo');
  assert.equal(chain.chain,'regtest');
  assert.equal(chain.pruned,true);
  await rpc('generate',[125]);
  const {sql}=await openDatabase(':memory:',{log:()=>{}});
  try {
    const core=await openCoreWallet(sql,rpc,2,'regtest');
    const health=await core.status();
    assert.equal(health.network,'regtest');
    assert.equal(health.state,'Synchronized');
    assert.equal(health.wallet,'Signing available');
    sql.exec("INSERT INTO accounts(id,email,created_at) VALUES('a','a@example.invalid',0)");
    sql.exec("INSERT INTO mining_deposits(id,owner,amount,created,confirmed,reviewer,sponsor,price,days,daily,commission) VALUES('d','a',1000000,0,NULL,NULL,NULL,1000000,365,100,0)");
    await core.invoice('d');
    const address=sql.prepare('SELECT address FROM core_invoices').get().address;
    await rpc('sendtoaddress',[address,1]);
    await rpc('generate',[1]);
    await core.poll();
    assert.equal(sql.prepare('SELECT confirmed FROM mining_deposits').get().confirmed,null);
    await rpc('generate',[1]);
    await core.poll();
    await core.poll();
    assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM mining_contracts').get().n,1);
    const permanent=await core.accountAddress('a');
    assert.equal(await core.accountAddress('a'),permanent);
    sql.exec("INSERT INTO accounts(id,email,created_at) VALUES('b','b@example.invalid',0)");
    sql.exec("INSERT INTO mining_settings(request_id,actor,changed,mode,minutes,price,days,daily,commission,issue_addresses) VALUES('pause','owner',0,'fixed',20,1000000,365,2850,500,0)");
    assert.equal(await core.accountAddress('a'),permanent);
    assert.equal(await core.accountAddress('b'),null);
    await rpc('sendtoaddress',[permanent,1.23456789]);
    await rpc('generate',[1]);
    await core.poll();
    assert.equal(sql.prepare('SELECT count(*) n FROM core_receipts').get().n,0);
    await rpc('sendtoaddress',[permanent,2.00000011]);
    await rpc('generate',[2]);
    const resumed=await openCoreWallet(sql,rpc,2,'regtest');
    assert.equal(await resumed.accountAddress('a'),permanent);
    await resumed.poll();
    await resumed.poll();
    assert.equal(sql.prepare('SELECT count(*) n FROM core_receipts').get().n,2);
    assert.equal(sql.prepare("SELECT sum(amount) total FROM mining_deposits WHERE id<>'d'").get().total,3234568);
    sql.exec("INSERT INTO mining_settings(request_id,actor,changed,mode,minutes,price,days,daily,commission,issue_addresses) VALUES('resume','owner',1,'fixed',20,1000000,365,2850,500,1)");
    const nextAddress=await resumed.accountAddress('b');
    assert.ok(nextAddress);
    assert.notEqual(nextAddress,permanent);
    const destination=await rpc('getnewaddress');
    sql.prepare("INSERT INTO mining_withdrawals(id,owner,address,amount,created) VALUES('w','a',?,500000,0)").run(destination);
    assert.ok(await core.approve('w','owner',Date.now()));
    const lost=async(method,params)=>{
      if(method==='gettransaction')throw Error('disconnected');
      const result=await rpc(method,params);
      if(method==='sendrawtransaction')throw Error('lost reply');
      return result;
    };
    await assert.rejects((await openCoreWallet(sql,lost,2,'regtest')).poll());
    // Model an outstanding payout journal restored from the previous single-send schema.
    const prior=sql.prepare('SELECT raw,txid FROM core_batches').get();
    const signed=prior.txid;
    sql.prepare("INSERT INTO core_payouts(withdrawal,raw,txid) VALUES('w',?,?)").run(prior.raw,signed);
    sql.exec("UPDATE mining_withdrawals SET batch_id=NULL WHERE id='w'; DELETE FROM core_batches");
    await rpc('generate',[1]);
    await (await openCoreWallet(sql,rpc,2,'regtest')).poll();
    assert.deepEqual({...sql.prepare('SELECT status,receipt FROM mining_withdrawals').get()},{status:'Paid',receipt:signed});
    assert.equal(await rpc('getreceivedbyaddress',[destination,1]),0.5);
  } finally {sql.close()}
});

test('Core batches 30 approvals, retains overflow, and resumes the same transaction after restart',
  {skip:!process.env.DOGE_REGTEST_URL},async()=>{
  const rpc=coreRpc({...process.env,DOGE_RPC_URL:process.env.DOGE_REGTEST_URL});
  assert.equal((await rpc('getblockchaininfo')).chain,'regtest');
  await rpc('generate',[125]);
  const {sql}=await openDatabase(':memory:',{log:()=>{}});
  try {
    const wallet=await openCoreWallet(sql,rpc,2,'regtest');
    sql.exec("INSERT INTO accounts(id,email,created_at) VALUES('a','a@example.invalid',0)");
    const request=sql.prepare("INSERT INTO mining_withdrawals(id,owner,address,amount,created) VALUES(?,'a',?,?,?)");
    const setting=sql.prepare(`INSERT INTO mining_settings(request_id,actor,changed,mode,minutes,price,days,daily,commission,auto_withdraw_limit,payout_batch_size)
      VALUES(?,'owner',0,'fixed',20,1000000,365,2850,0,?,30)`);
    const recipients=[await rpc('getnewaddress'),await rpc('getnewaddress')];
    request.run('before',recipients[0],500000,0);
    setting.run('enable',500000);
    for(let index=0;index<31;index++)request.run('auto-'+index,recipients[index%2],500000,index+1);
    request.run('larger',recipients[0],500001,50);
    const statuses=sql.prepare('SELECT status FROM mining_withdrawals WHERE id=?');
    assert.equal(statuses.get('before').status,'Pending');
    assert.equal(statuses.get('larger').status,'Pending');
    assert.equal(sql.prepare("SELECT COUNT(*) n FROM mining_withdrawals WHERE status='Approved' AND reviewer='automatic'").get().n,31);
    assert.equal(wallet.approve(['larger','missing'],'owner',Date.now()),false);
    assert.equal(statuses.get('larger').status,'Pending');
    const disconnect=async(method,args)=>{
      if(method==='gettransaction')throw Error('disconnected');
      const value=await rpc(method,args);
      if(method==='sendrawtransaction')throw Error('lost reply');
      return value;
    };
    await assert.rejects((await openCoreWallet(sql,disconnect,2,'regtest')).poll());
    const first=sql.prepare('SELECT * FROM core_batches').get();
    assert.ok(first.raw);
    assert.equal(sql.prepare("SELECT count(*) n FROM mining_withdrawals WHERE status='Sending'").get().n,30);
    await rpc('generate',[1]);
    await (await openCoreWallet(sql,rpc,2,'regtest')).poll();
    assert.equal(sql.prepare("SELECT count(*) n FROM mining_withdrawals WHERE status='Paid' AND chain_txid=?").get(first.txid).n,30);
    assert.equal(await rpc('getreceivedbyaddress',[recipients[0],1]),7.5);
    assert.equal(await rpc('getreceivedbyaddress',[recipients[1],1]),7.5);
    assert.equal(sql.prepare("SELECT count(*) n FROM mining_withdrawals WHERE status='Approved'").get().n,1);
    assert.ok(wallet.approve(['larger','before'],'owner',Date.now()));
    assert.ok(wallet.approve(['larger','before'],'owner',Date.now()));
    await wallet.poll();
    await rpc('generate',[1]);
    await wallet.poll();
    assert.equal(sql.prepare("SELECT count(*) n FROM mining_withdrawals WHERE status='Paid'").get().n,33);
    assert.equal(sql.prepare('SELECT count(*) n FROM core_batches WHERE finished=1').get().n,2);
    assert.equal(await rpc('getreceivedbyaddress',[recipients[0],1]),9.000001);
    assert.equal(await rpc('getreceivedbyaddress',[recipients[1],1]),7.5);
  } finally {sql.close()}
});

test('node status separates connectivity, synchronization and wallet readiness',async()=>{
  const {sql}=await openDatabase(':memory:',{log:()=>{}});
  let failed='',mine=true,unlocked_until=0;
  const info={chain:'main',pruned:true,blocks:10,headers:10,mediantime:Date.now()/1000};
  const rpc=async method=>{
    if(method===failed)throw Error('private upstream failure');
    return {getblockchaininfo:info,getnewaddress:'anchor',getwalletinfo:{unlocked_until},validateaddress:{ismine:mine}}[method];
  };
  try {
    const wallet=await openCoreWallet(sql,rpc);
    assert.equal((await wallet.status()).wallet,'Locked');
    unlocked_until=Date.now()/1000+100;
    assert.equal((await wallet.status()).wallet,'Signing available');
    info.headers++;
    assert.equal((await wallet.status()).state,'Synchronizing');
    mine=false;
    assert.equal((await wallet.status()).wallet,'Wallet mismatch');
    failed='getwalletinfo';
    assert.equal((await wallet.status()).wallet,'Unavailable');
    failed='getblockchaininfo';
    const offline=await wallet.status();
    assert.equal(offline.reachable,false);
    assert.deepEqual(Object.keys(offline).sort(),['checked','reachable']);
  } finally {sql.close()}
});

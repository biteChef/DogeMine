import {test} from 'node:test';
import assert from 'node:assert/strict';
import {networkSample} from '../worker/network.mjs';
const hash='a'.repeat(64),now=Date.now(),tip={name:'DOGE.main',hash,height:1234567};
function fixture(age){
  return async url=>Response.json(url.includes('/blocks/')?{...tip,bits:0x1d00ffff,time:new Date(now-age).toISOString()}:tip);
}
test('network sample decodes the block target and expresses earnings per MH/s per day',async()=>{
 const result=await networkSample(fixture(60000),now);
 assert.equal(result.difficulty,1);
 assert.ok(Math.abs(result.daily*result.hashrate/1e6-14400000)<0.000001);
});
test('stale chain data cannot set a mining rate',async()=>{
 await assert.rejects(networkSample(fixture(2*3600000),now),/stale/);
});
test('endpoint can fetch and reuse a valid tip when platform cache access is forbidden',async()=>{
 const {networkResponse}=await import('../worker/network.mjs');
 const prior=Object.getOwnPropertyDescriptor(globalThis,'caches');
 Object.defineProperty(globalThis,'caches',{configurable:true,get(){throw Error('Cache forbidden')}});
 try{
   let calls=0;
   const send=url=>{calls++;return fixture(60000)(url)};
   const req=new Request('https://example.com/api/network');
   for(let i=0;i<2;i++){
     const response=await networkResponse(req,send);
     assert.equal(response.status,200);
     assert.equal((await response.json()).height,tip.height);
   }
   assert.equal(calls,2);
 }finally{if(prior)Object.defineProperty(globalThis,'caches',prior);else delete globalThis.caches}
});
test('rate-limited primary recovers through a verified Bitcore DOGE mainnet block',async()=>{
 const send=async url=>url.includes('bitcore.io')?Response.json({height:tip.height,hash,chain:'DOGE',network:'mainnet',processed:true,time:new Date(now).toISOString(),bits:0x1d00ffff}):new Response(null,{status:429});
 const sample=await networkSample(send,now);
 assert.equal(sample.source,'Bitcore');
 assert.equal(sample.difficulty,1);
});

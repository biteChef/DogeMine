const chainUrl='https://api.blockcypher.com/v1/doge/main';
export async function networkSample(send=fetch,now=Date.now()){
  async function read(url){
    const response=await send(url,{signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw Error(new URL(url).hostname+' HTTP '+response.status);
    return response.json();
  }
  async function blockCypher(){
    const tip=await read(chainUrl);
    if(tip.name!=='DOGE.main'||!Number.isSafeInteger(tip.height)||!/^[0-9a-f]{64}$/.test(tip.hash))throw Error('Invalid tip');
    const block=await read(chainUrl+'/blocks/'+tip.hash+'?limit=1');
    if(block.hash!==tip.hash||block.height!==tip.height)throw Error("Block mismatch");
    return decode(block,"BlockCypher");
  }
  function decode(block,source){
    const blockTime=Date.parse(block.time),bits=block.bits,exponent=Math.floor(bits/2**24),mantissa=bits%2**24;
    if(!Number.isSafeInteger(block.height)||block.height<=0||!Number.isInteger(bits)||exponent<3||exponent>32||mantissa<=0||mantissa>=0x800000||!Number.isFinite(blockTime)||now-blockTime>3600000||blockTime-now>600000)throw Error('Invalid or stale block');
    const target=mantissa*2**(8*(exponent-3));
    const difficulty=65535*2**208/target;
    const hashesPerBlock=2**256/(target+1);
    return {source,height:block.height,blockTime,observed:now,difficulty,hashrate:hashesPerBlock/60,daily:1e6*86400*10000/hashesPerBlock};
  }
  try{return await blockCypher()}catch(first){
    try{
      const block=await read("https://api.bitcore.io/api/DOGE/mainnet/block/tip");
      if(block.chain!=="DOGE"||block.network!=="mainnet"||!block.processed||!/^([a-f0-9]{64})$/.test(block.hash))throw Error("Invalid Bitcore tip");
      return decode(block,"Bitcore");
    }catch(second){throw Error(first.message+" / "+second.message)}
  }
}
// Workers can reuse plain sample data across requests handled by the same isolate.
let recentSample;
export async function networkResponse(request,send=fetch){
  if(request.method!=='GET')return new Response(null,{status:405});
  try{
    if(!recentSample||Date.now()-recentSample.observed>=60000){
      const sample=await networkSample(send);
      if(!recentSample||sample.observed>=recentSample.observed)recentSample=sample;
    }
    return Response.json(recentSample,{headers:{'Cache-Control':'no-store'}});
  }catch(error){
    console.warn('Dogecoin network sample unavailable:',error.message);
    return Response.json({error:'Dogecoin network data unavailable'},{status:503,headers:{'Cache-Control':'no-store'}});
  }
}

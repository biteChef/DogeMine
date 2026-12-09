// Errors: identical messages from the same place within an hour are counted on one row.
export async function logError(env,source,route,message,detail){
  try{
    const now=Date.now(),msg=String(message||'Unknown error').slice(0,300),info=detail?String(detail).slice(0,2000):null;
    const hit=await env.DB.prepare('UPDATE error_log SET count=count+1,last_at=?,detail=COALESCE(?,detail) WHERE seq=(SELECT seq FROM error_log WHERE source=? AND route IS ? AND message=? AND last_at>? ORDER BY seq DESC LIMIT 1)')
      .bind(now,info,source,route||null,msg,now-3600000).run();
    if(!(hit.meta?.changes))await env.DB.prepare('INSERT INTO error_log(source,route,message,detail,first_at,last_at) VALUES(?,?,?,?,?,?)').bind(source,route||null,msg,info,now,now).run();
  }catch(e){console.error('Could not record error',e)}
}


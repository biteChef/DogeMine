import {adminBackupTables,adminSchemaVersion} from './admin.mjs';
import {logError} from './errors.mjs';
// Backups. The same JSON format is used for the owner's "Download backup" button and for the
// automatic daily copy that background jobs store in the BACKUPS bucket (Cloudflare R2, or a
// folder when running locally). `npm run restore` reads either.
export const backupKeepDays=env=>Math.max(1,Math.min(365,parseInt(env.DOGEMINE_BACKUP_DAYS)||30));
export async function buildBackup(env,now,createdBy){
  const tables={};let rows=0;
  for(const t of adminBackupTables){tables[t]=(await env.DB.prepare('SELECT * FROM '+t).bind().all()).results;rows+=tables[t].length}
  return {rows,body:JSON.stringify({format:'dogemine-backup',schema:adminSchemaVersion,created:now,createdBy,rows,tables})};
}
const backupKey=day=>'dogemine-backup-'+day+'.json';
// Once per UTC day: write today's copy and remove copies older than the retention period.
export async function runDailyBackup(env,now){
  if(!env.BACKUPS)return {skipped:'no BACKUPS storage'};
  const day=new Date(now).toISOString().slice(0,10);
  const claimed=(await env.DB.prepare('INSERT OR IGNORE INTO backup_runs(day,key,at,ok) VALUES(?,?,?,0)').bind(day,backupKey(day),now).run()).meta?.changes;
  if(!claimed){
    // A failed run for today may be retried; a finished one is left alone.
    const prior=await env.DB.prepare('SELECT ok FROM backup_runs WHERE day=?').bind(day).first();
    if(prior?.ok)return {skipped:'already backed up today'};
  }
  try{
    const {rows,body}=await buildBackup(env,now,'automatic');
    await env.BACKUPS.put(backupKey(day),body,{httpMetadata:{contentType:'application/json'}});
    const cutoff=backupKey(new Date(now-backupKeepDays(env)*86400000).toISOString().slice(0,10));
    let removed=0;
    const listed=await env.BACKUPS.list({prefix:'dogemine-backup-'});
    for(const o of listed.objects||[])if(o.key<cutoff){await env.BACKUPS.delete(o.key);removed++}
    await env.DB.prepare('UPDATE backup_runs SET rows=?,bytes=?,at=?,ok=1,detail=? WHERE day=?').bind(rows,body.length,now,removed?removed+' old copies removed':null,day).run();
    return {day,rows,bytes:body.length,removed};
  }catch(error){
    await env.DB.prepare('UPDATE backup_runs SET at=?,ok=0,detail=? WHERE day=?').bind(now,String(error?.message||error).slice(0,300),day).run();
    await logError(env,'job','daily backup',error?.message||error,error?.stack);
    return {error:String(error?.message||error)};
  }
}
// Stored copies, newest first, for the owner console.
export async function listBackups(env){
  if(!env.BACKUPS)return [];
  const listed=await env.BACKUPS.list({prefix:'dogemine-backup-'});
  return (listed.objects||[]).map(o=>({key:o.key,size:o.size,uploaded:o.uploaded?new Date(o.uploaded).getTime():null})).sort((a,b)=>a.key<b.key?1:-1);
}
export async function readBackup(env,key){
  if(!env.BACKUPS||!/^dogemine-backup-\d{4}-\d{2}-\d{2}\.json$/.test(key))return null;
  const o=await env.BACKUPS.get(key);
  return o?await o.text():null;
}

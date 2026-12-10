import {ledgerTerms,pollRates,settlement,creditPoint} from './rates.mjs';
import {adminStaffList} from './admin.mjs';
import {deliverNotificationEmails} from './email.mjs';
import {logError} from './errors.mjs';
import {runDailyBackup} from './backups.mjs';
// Background jobs. Run by the Worker's scheduled() handler (cron), by the dev server every few
// minutes, by an owner from Settings ("Run now"), or by an external scheduler via /api/jobs/run.
// Every step is idempotent, so overlapping or repeated runs are harmless.
export async function runJobs(env,source,now=Date.now()){
  const db=env.DB,q=(sql,...args)=>db.prepare(sql).bind(...args);
  const run=await q('INSERT INTO job_runs(source,started) VALUES(?,?) RETURNING seq',source,now).first();
  const detail={};
  try{
    const terms=await ledgerTerms(db);
    // 1. Network reward rate (only polls when due; no-op in fixed mode)
    await pollRates(db,terms);
    detail.mode=terms.mode;
    // 2. Credit mining rewards up to the last credit boundary for every account
    const before=(await q("SELECT COUNT(*) AS n FROM demo_ledger WHERE description='Mining reward'").first()).n;
    const owners=(await q('SELECT DISTINCT owner FROM mining_contracts').all()).results;
    for(const {owner} of owners)await settlement(db,owner,creditPoint(terms,now)).run();
    detail.accounts=owners.length;
    detail.rewards=(await q("SELECT COUNT(*) AS n FROM demo_ledger WHERE description='Mining reward'").first()).n-before;
    // 3. Housekeeping
    detail.sessionsRemoved=(await q('DELETE FROM sessions WHERE expires_at<=?',now).run()).meta?.changes??0;
    detail.attemptsRemoved=(await q('DELETE FROM auth_requests WHERE at<?',now-2*86400000).run()).meta?.changes??0;
    await q('DELETE FROM notifications WHERE read_at IS NOT NULL AND created<?',now-90*86400000).run();
    await q('DELETE FROM job_runs WHERE seq<=(SELECT MAX(seq) FROM job_runs)-500').run();
    // Keep the error log short: 30 days, and at most 500 distinct errors.
    await q('DELETE FROM error_log WHERE last_at<?',now-30*86400000).run();
    await q('DELETE FROM error_log WHERE seq<=(SELECT MAX(seq) FROM error_log)-500').run();
    await q('DELETE FROM backup_runs WHERE at<?',now-400*86400000).run();
    // 4. Daily summary for staff (once per UTC day)
    const day=new Date(now).toISOString().slice(0,10);
    const count=async(sql,...args)=>(await q(sql,...args).first()).n;
    const deposits=await count('SELECT COUNT(*) AS n FROM external_deposits WHERE confirmed IS NULL');
    const withdrawals=await count("SELECT COUNT(*) AS n FROM mining_withdrawals WHERE status='Pending'");
    const tickets=await count("SELECT COUNT(*) AS n FROM support_tickets WHERE status='Open'");
    const joined=await count('SELECT COUNT(*) AS n FROM accounts WHERE created_at>?',now-86400000);
    const body=deposits+' deposit'+(deposits===1?'':'s')+' to confirm · '+withdrawals+' withdrawal'+(withdrawals===1?'':'s')+' to review · '+tickets+' ticket'+(tickets===1?'':'s')+' waiting · '+joined+' new account'+(joined===1?'':'s')+' in 24 h';
    let summaries=0;
    for(const s of await adminStaffList(env)){
      if(!s.account)continue;
      summaries+=(await q("INSERT OR IGNORE INTO notifications(id,account,kind,title,body,link,created) VALUES(?,?,'Summary','Daily summary',?,'#admin',?)",'summary:'+day+':'+s.account,s.account,body,now).run()).meta?.changes??0;
    }
    detail.summaries=summaries;
    // 5. Email queued notifications
    const mail=await deliverNotificationEmails(env,now);
    detail.emailsSent=mail.sent;detail.emailsFailed=mail.failed;
    // 6. Automatic daily backup (once per UTC day, when BACKUPS storage is set up)
    const backup=await runDailyBackup(env,now);
    if(backup.day)detail.backup=backup.day;else if(backup.error)detail.backupError=backup.error;
    await q('UPDATE job_runs SET finished=?,ok=1,detail=? WHERE seq=?',Date.now(),JSON.stringify(detail),run.seq).run();
    return {ok:true,...detail};
  }catch(error){
    await logError(env,'job','background jobs',error?.message||error,error?.stack);
    await q('UPDATE job_runs SET finished=?,ok=0,detail=? WHERE seq=?',Date.now(),JSON.stringify({...detail,error:String(error?.message||error).slice(0,300)}),run.seq).run();
    return {ok:false,error:String(error?.message||error)};
  }
}

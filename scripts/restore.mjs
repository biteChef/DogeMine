// Restore rehearsal: rebuild a DogeMine database from an owner backup and verify it.
//   npm run restore -- dogemine-backup-….json [out.sqlite]
// Creates a NEW SQLite file (never overwrites), applies all migrations, loads every table with
// triggers suspended (so history is not replayed twice), then checks row counts, per-account
// ledger balances, foreign keys and integrity. Browse the result with:
//   DOGEMINE_DB=<out.sqlite> npm run dev
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,existsSync,mkdirSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const [input,outArg]=process.argv.slice(2);
const fail=msg=>{console.error('\n  ✗ '+msg+'\n');process.exit(1)};
if(!input)fail('Usage: npm run restore -- <backup.json> [out.sqlite]');
let backup;
try{backup=JSON.parse(readFileSync(input,'utf8'))}catch(e){fail('Cannot read backup: '+e.message)}
if(backup.format!=='dogemine-backup'||typeof backup.tables!=='object')fail('Not a DogeMine backup file.');
const journal=JSON.parse(readFileSync(path.join(root,'drizzle/meta/_journal.json'),'utf8')).entries.map(e=>e.tag);
if(!journal.includes(backup.schema))fail('Backup schema '+backup.schema+' is newer than this code (latest '+journal.at(-1)+'). Update the code first.');

const out=path.resolve(outArg||path.join(root,'.dev-data','restore-'+new Date(backup.created).toISOString().slice(0,19).replace(/[:T]/g,'-')+'.sqlite'));
mkdirSync(path.dirname(out),{recursive:true});
if(existsSync(out))fail(out+' already exists. Choose another output file.');

const db=new DatabaseSync(out);
db.exec('PRAGMA foreign_keys=OFF');
db.exec('CREATE TABLE IF NOT EXISTS _dev_migrations(tag TEXT PRIMARY KEY, applied INTEGER NOT NULL)');
for(const tag of journal){db.exec(readFileSync(path.join(root,'drizzle',tag+'.sql'),'utf8'));db.prepare('INSERT INTO _dev_migrations VALUES(?,?)').run(tag,Date.now())}

const triggers=db.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger'").all();
const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t=>t.name));
db.exec('BEGIN');
try{
  for(const t of triggers)db.exec('DROP TRIGGER '+t.name);
  for(const [table,rows] of Object.entries(backup.tables)){
    if(!tables.has(table))fail('Unknown table in backup: '+table);
    if(!/^[a-z_]+$/.test(table))fail('Invalid table name: '+table);
    db.exec('DELETE FROM '+table);// migrations may seed default rows
    for(const row of rows){
      const cols=Object.keys(row);
      if(!cols.every(c=>/^[a-z_]+$/.test(c)))fail('Invalid column in '+table);
      db.prepare('INSERT INTO '+table+'('+cols.join(',')+') VALUES('+cols.map(()=>'?').join(',')+')').run(...cols.map(c=>row[c]));
    }
  }
  for(const t of triggers)db.exec(t.sql);
  if(backup.tables.core_wallet?.length)db.exec('CREATE TABLE core_restore_hold (reason TEXT)');
  db.exec('COMMIT');
}catch(e){db.exec('ROLLBACK');fail('Restore failed: '+e.message)}

// Verification
const problems=[];
for(const [table,rows] of Object.entries(backup.tables)){
  const n=db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n;
  if(n!==rows.length)problems.push(table+': '+n+' rows restored, '+rows.length+' in backup');
}
const expected=new Map();
for(const r of backup.tables.demo_ledger||[])expected.set(r.account_id,(expected.get(r.account_id)||0)+r.amount_micro);
for(const r of db.prepare('SELECT account_id,SUM(amount_micro) AS total FROM demo_ledger GROUP BY account_id').all())
  if(r.total!==expected.get(r.account_id))problems.push('balance mismatch for '+r.account_id);
const fk=db.prepare('PRAGMA foreign_key_check').all();if(fk.length)problems.push(fk.length+' foreign key problems');
const integrity=db.prepare('PRAGMA integrity_check').get();if(Object.values(integrity)[0]!=='ok')problems.push('integrity check failed');
db.close();

const total=Object.values(backup.tables).reduce((n,r)=>n+r.length,0);
if(problems.length)fail('Restored to '+out+' but verification found problems:\n    '+problems.join('\n    '));
console.log(`
  ✓ Restore rehearsal passed
  Backup        ${path.basename(input)} (${new Date(backup.created).toLocaleString()}, by ${backup.createdBy||'unknown'})
  Restored      ${total} rows across ${Object.keys(backup.tables).length} tables, ${expected.size} account balance${expected.size===1?' matches':'s match'}
  Database      ${path.relative(process.cwd(),out)}

  Browse it:    DOGEMINE_DB=${path.relative(root,out)} npm run dev
`);

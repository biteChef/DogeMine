// Make a backup right now, from the command line (for example before an update).
//   npm run backup                 → DATA_DIR/backups/manual-dogemine-backup-<time>.json
//   npm run backup -- out.json     → a file of your choice
// In Docker:  docker compose exec app npm run backup
// The file has the same format as Admin → System → Download backup and works with `npm run restore`.
import path from 'node:path';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {buildBackup} from '../worker/backups.mjs';
import {root,requireNode,openDatabase} from './node-runtime.mjs';

requireNode('npm run backup');
const dataDir=path.resolve(process.env.DATA_DIR||path.join(root,'data'));
const dbFile=process.env.DOGEMINE_DB?path.resolve(process.env.DOGEMINE_DB):path.join(dataDir,'dogemine.sqlite');
if(!existsSync(dbFile)){console.error('\n  ✗ No database at '+dbFile+'. Set DATA_DIR or DOGEMINE_DB.\n');process.exit(1)}
const {sql,DB}=await openDatabase(dbFile,{migrate:false}).catch(e=>{console.error('\n  ✗ '+e.message+'\n');process.exit(1)});
const now=Date.now();
const {rows,body}=await buildBackup({DB},now,'command line');
const out=path.resolve(process.argv[2]||path.join(dataDir,'backups','manual-dogemine-backup-'+new Date(now).toISOString().slice(0,19).replace(/[:T]/g,'-')+'.json'));
if(existsSync(out)){console.error('\n  ✗ '+out+' already exists.\n');process.exit(1)}
mkdirSync(path.dirname(out),{recursive:true});
writeFileSync(out,body,{mode:0o600});
sql.close();
console.log('\n  ✓ Backup written: '+out+'\n    '+rows+' rows, '+(body.length/1024).toFixed(0)+' KB. Keep it somewhere private.\n');

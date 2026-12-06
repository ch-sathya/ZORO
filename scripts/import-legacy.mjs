import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pool } from '../database.mjs';
import '../workspace.mjs';
import '../library.mjs';
import { getState } from '../account.mjs';

if (!pool) throw new Error('Legacy migration requires DATABASE_URL.');
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const [directory, browserFile] = args.filter(item=>item !== '--apply');
if (!directory || !existsSync(directory)) throw new Error('Usage: node scripts/import-legacy.mjs /path/to/legacy-data [browser-export.json] [--apply]');
const fields = {
  tasks:'id kind state step goal due created input context result',
  notes:'id title body created', events:'id title day time', routines:'id time zone last_day',
  memory:'id body created', documents:'id title hash created passages searchable',
  passages:'document_id title page passage content',
};
const snapshots = {};
for (const [file, tables] of [
  ['zoro.sqlite',['tasks','notes','events','routines','memory']],
  ['library.sqlite',['documents','passages']],
]) {
  const path = join(directory,file);
  if (!existsSync(path)) continue;
  const db = new DatabaseSync(path,{readOnly:true});
  db.exec('BEGIN');
  try {
    for (const table of tables) snapshots[table] = db.prepare('SELECT * FROM '+table).all();
  } finally { db.close(); }
}
const browser = browserFile ? JSON.parse(readFileSync(browserFile,'utf8')) : {};
if (browser.chats && (!Array.isArray(browser.chats) || !browser.chats.every(chat =>
  typeof chat.id==='string' && typeof chat.title==='string' && Array.isArray(chat.messages) &&
  chat.messages.every(message=>['user','assistant'].includes(message.role) && typeof message.content==='string')))) {
  throw new Error('Invalid browser export.');
}
const client = await pool.connect();
try {
  await client.query('BEGIN');
  const counts = {};
  for (const [table, rows] of Object.entries(snapshots)) {
    const columns = fields[table].split(' ');
    let inserted = 0;
    let skipped = 0;
    for (const row of rows) {
      if (table==='passages' && !(await client.query('SELECT 1 FROM documents WHERE id=$1',[row.document_id])).rowCount) {
        skipped++;
        continue;
      }
      const values = columns.map(key => key === 'searchable' ? row[key] ?? 1 : row[key] ?? null);
      const result = await client.query('INSERT INTO '+table+'('+columns.join(',')+') VALUES ('+
        columns.map((_,i)=>'$'+(i+1)).join(',')+') ON CONFLICT DO NOTHING',values);
      inserted += result.rowCount;
      if (!result.rowCount) {
        const keys = table==='passages' ? ['document_id','passage'] : ['id'];
        const existing = (await client.query('SELECT '+columns.join(',')+' FROM '+table+' WHERE '+
          keys.map((key,i)=>key+'=$'+(i+1)).join(' AND '),keys.map(key=>row[key]))).rows[0];
        if(!existing || columns.some((key,i)=>existing[key] !== values[i])) skipped++;
      }
    }
    counts[table]={source:rows.length,inserted,identical:rows.length-inserted-skipped,conflicts:skipped};
  }
  if (browser.chats) {
    const row = (await client.query("SELECT value FROM owner_state WHERE kind='chats' FOR UPDATE")).rows[0];
    const existing = new Set(row.value.map(chat=>chat.id));
    const candidates = browser.chats.filter(chat=>!chat.temporary);
    const added = candidates.filter(chat=>!existing.has(chat.id));
    if (added.length) await client.query("UPDATE owner_state SET value=$1,revision=revision+1 WHERE kind='chats'",[JSON.stringify([...row.value,...added])]);
    counts.chats={source:candidates.length,inserted:added.length,existing:candidates.length-added.length};
  }
  if (browser.profile) {
    const current = await getState('settings');
    if (current.revision===0) await client.query("UPDATE owner_state SET value=$1,revision=1 WHERE kind='settings' AND revision=0",
      [JSON.stringify({ profile:browser.profile,privacy:{history:browser.privacy?.history!==false,memory:browser.privacy?.memory!==false},
        docs:browser.privacy?.documentRetrieval!==false,profiles:{},voice:'af_heart',speed:1 })]);
  }
  console.log(JSON.stringify({mode:apply?'apply':'dry run',counts},null,2));
  const conflicts = Object.values(counts).some(count=>count.conflicts>0);
  await client.query(apply && !conflicts ? 'COMMIT' : 'ROLLBACK');
  if (conflicts) { console.error('Conflicts found. No imported data was committed.'); process.exitCode=1; }
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally { client.release(); await pool.end(); }

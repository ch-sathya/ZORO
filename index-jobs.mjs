import { randomUUID } from 'node:crypto';
import { database, pool, migrate } from './database.mjs';
import { extractPdf } from './pdf.mjs';
import { cleanOriginals, queueOriginalRemoval, readOriginal } from './uploads.mjs';
import { addDocument, editDocument } from './library.mjs';

if (pool) await migrate('index-jobs:001', `
  CREATE TABLE IF NOT EXISTS index_jobs(
    id TEXT PRIMARY KEY, state TEXT NOT NULL, created BIGINT NOT NULL,
    input JSONB NOT NULL, result JSONB, error TEXT
  );
  CREATE INDEX IF NOT EXISTS index_jobs_queued ON index_jobs(created) WHERE state IN ('queued','processing');
`);
export async function enqueueDocument(input) {
  const id = randomUUID();
  await pool.query("INSERT INTO index_jobs(id,state,created,input) VALUES($1,'queued',$2,$3)",[id,Date.now(),JSON.stringify(input)]);
  return {id,state:'queued'};
}
export async function getDocumentJob(id) {
  return (await pool.query('SELECT id,state,result,error FROM index_jobs WHERE id=$1',[id])).rows[0];
}
const db = pool ? database() : null;

async function failJob(id, key, error) {
  await db.transaction(async () => {
    await db.prepare("UPDATE index_jobs SET state='failed',error=? WHERE id=?")
      .run(error.code === 'ENOENT' ? 'The uploaded file is missing.' : error.message, id);
    await queueOriginalRemoval(key);
  });
}

export function startIndexWorker() {
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await cleanOriginals().catch(() => console.error('Upload cleanup will retry.'));
      const job = (await pool.query("SELECT * FROM index_jobs WHERE state IN ('processing','queued') ORDER BY created LIMIT 1")).rows[0];
      if (!job) return;
      const {original,title,searchable,documentId} = job.input;
      await pool.query("UPDATE index_jobs SET state='processing' WHERE id=$1",[job.id]);
      let pages;
      const pdf = original.type === 'application/pdf';
      try {
        const bytes = await readOriginal(original.key);
        pages = pdf ? await extractPdf(bytes, AbortSignal.timeout(25000), true) : [new TextDecoder('utf-8', {fatal:true}).decode(bytes)];
        if (pages.some(page => page.includes('\0'))) throw new Error('Upload a UTF-8 text document.');
      } catch (error) {
        await failJob(job.id, original.key, error);
        return;
      }
      try {
        await db.transaction(async () => {
          const result = documentId ? await editDocument(documentId,title,searchable,pages,pdf,original)
            : await addDocument(title,pages,pdf,original);
          if (result.duplicate) await queueOriginalRemoval(original.key);
          await db.prepare("UPDATE index_jobs SET state='done',result=? WHERE id=?").run(JSON.stringify(result), job.id);
        });
      } catch (error) {
        if (error.code) throw error;
        await failJob(job.id, original.key, error);
      }
    } catch { console.error('Document indexing cycle failed.'); }
    finally { busy = false; }
  }, 1000);
}

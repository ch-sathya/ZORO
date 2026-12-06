import { randomUUID } from 'node:crypto';
import { pool, schemaQuery } from './database.mjs';
import { extractPdf } from './pdf.mjs';
import { readOriginal, removeOriginal } from './uploads.mjs';
import { addDocument, editDocument } from './library.mjs';

if (pool) await schemaQuery(`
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
export function startIndexWorker() {
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const job = (await pool.query("SELECT * FROM index_jobs WHERE state IN ('processing','queued') ORDER BY created LIMIT 1")).rows[0];
      if (!job) return;
      const {original,title,searchable,documentId} = job.input;
      await pool.query("UPDATE index_jobs SET state='processing' WHERE id=$1",[job.id]);
      let result;
      try {
        const bytes = await readOriginal(original.key);
        const pdf = original.type === 'application/pdf';
        const pages = pdf ? await extractPdf(bytes,AbortSignal.timeout(25000),true) : [new TextDecoder('utf-8',{fatal:true}).decode(bytes)];
        if (pages.some(page=>page.includes('\0'))) throw new Error('Upload a UTF-8 text document.');
        result = documentId ? await editDocument(documentId,title,searchable,pages,pdf,original)
          : await addDocument(title,pages,pdf,original);
        if (result.duplicate) await removeOriginal(original.key);
      } catch (error) {
        // Retain input on transient database failures so the next cycle can retry.
        if (error.code && error.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw error;
        await pool.query("UPDATE index_jobs SET state='failed',error=$1 WHERE id=$2",[error.message,job.id]);
        await removeOriginal(original.key);
        return;
      }
      await pool.query("UPDATE index_jobs SET state='done',result=$1 WHERE id=$2",[JSON.stringify(result),job.id]);
    } catch { console.error('Document indexing cycle failed.'); }
    finally { busy = false; }
  }, 1000);
}

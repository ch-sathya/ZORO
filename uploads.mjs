import { mkdir, writeFile, unlink, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { database, migrate, production } from './database.mjs';
const directory = process.env.ZORO_UPLOAD_DIR || new URL('./data/uploads/', import.meta.url).pathname;
const db = production ? database() : null;
if (production) {
  await mkdir(directory,{recursive:true,mode:0o700});
  await migrate('uploads:001', 'CREATE TABLE IF NOT EXISTS upload_cleanup (key TEXT PRIMARY KEY)');
}
const validKey = key => typeof key === 'string' && /^[a-f0-9-]{36}$/.test(key);

export async function queueOriginalRemoval(key) {
  if (production && validKey(key)) await db.prepare('INSERT OR IGNORE INTO upload_cleanup(key) VALUES(?)').run(key);
}

export async function cleanOriginals() {
  for (const {key} of await db.prepare('SELECT key FROM upload_cleanup ORDER BY key LIMIT 20').all()) {
    try { await unlink(join(directory, key)); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await db.prepare('DELETE FROM upload_cleanup WHERE key=?').run(key);
  }
}
export async function storeOriginal(bytes, type) {
  if (!production) return null;
  const key=randomUUID();
  await writeFile(join(directory,key),bytes,{mode:0o600,flag:'wx'});
  return {key,type};
}
export async function removeOriginal(key) {
  if (validKey(key)) await unlink(join(directory,key)).catch(()=>{});
}
export async function readOriginal(key) {
  if (!validKey(key)) return null;
  return readFile(join(directory,key));
}

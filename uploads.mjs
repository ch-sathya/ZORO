import { mkdir, writeFile, unlink, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { production } from './database.mjs';
const directory = process.env.ZORO_UPLOAD_DIR || new URL('./data/uploads/', import.meta.url).pathname;
if (production) await mkdir(directory,{recursive:true,mode:0o700});
export async function storeOriginal(bytes, type) {
  if (!production) return null;
  const key=randomUUID();
  await writeFile(join(directory,key),bytes,{mode:0o600,flag:'wx'});
  return {key,type};
}
export async function removeOriginal(key) {
  if (key && /^[a-f0-9-]{36}$/.test(key)) await unlink(join(directory,key)).catch(()=>{});
}
export async function readOriginal(key) {
  if (!key || !/^[a-f0-9-]{36}$/.test(key)) return null;
  return readFile(join(directory,key));
}

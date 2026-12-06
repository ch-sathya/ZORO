import { createHash, randomUUID } from 'node:crypto';
import { removeOriginal } from './uploads.mjs';
import { database, production } from './database.mjs';

const db = database('library.sqlite');
const schema = `
  CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, hash TEXT NOT NULL, created BIGINT NOT NULL,
    passages INTEGER NOT NULL, searchable INTEGER NOT NULL DEFAULT 1, UNIQUE(title, hash)
  );
`;
await db.exec(schema + `
  PRAGMA journal_mode=WAL;
  PRAGMA busy_timeout=5000;
  CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5(
    document_id UNINDEXED, title, page UNINDEXED, passage UNINDEXED, content,
    tokenize='porter unicode61 remove_diacritics 2'
  );`, schema + `
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS original_key TEXT;
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS original_type TEXT;
  CREATE TABLE IF NOT EXISTS passages (
    document_id TEXT REFERENCES documents(id) ON DELETE CASCADE, title TEXT NOT NULL,
    page INTEGER, passage INTEGER NOT NULL, content TEXT NOT NULL, PRIMARY KEY(document_id, passage)
  );
  CREATE INDEX IF NOT EXISTS passages_text ON passages USING GIN(to_tsvector('english', title || ' ' || content));
`);
if (!production && !(await db.prepare('PRAGMA table_info(documents)').all()).some(column => column.name === 'searchable')) {
  await db.exec('ALTER TABLE documents ADD COLUMN searchable INTEGER NOT NULL DEFAULT 1');
}
const list = db.prepare('SELECT id, title, created, passages, searchable FROM documents ORDER BY created DESC, title');
const existing = db.prepare('SELECT id, title, created, passages FROM documents WHERE title = ? AND hash = ?');
const insertDocument = db.prepare('INSERT INTO documents (id, title, hash, created, passages) VALUES (?, ?, ?, ?, ?)');
const findDocument = db.prepare('SELECT * FROM documents WHERE id = ?');
const updateDocument = db.prepare('UPDATE documents SET title = ?, hash = ?, passages = ?, searchable = ? WHERE id = ?');
const updatePassageTitle = db.prepare('UPDATE passages SET title = ? WHERE document_id = ?');
const insertPassage = db.prepare('INSERT INTO passages VALUES (?, ?, ?, ?, ?)');
const removePassages = db.prepare('DELETE FROM passages WHERE document_id = ?');
const removeDocument = db.prepare('DELETE FROM documents WHERE id = ?');
const search = db.prepare(production ? `
  SELECT document_id, title, page, passage, content, ts_rank(to_tsvector('english', title || ' ' || content), q) AS score
  FROM passages CROSS JOIN to_tsquery('english', ?) q
  WHERE to_tsvector('english', title || ' ' || content) @@ q
    AND document_id IN (SELECT id FROM documents WHERE searchable = 1)
  ORDER BY score DESC LIMIT 18
` : `
  SELECT document_id, title, page, passage, content, bm25(passages, 0, 0.6, 0, 0, 1.0) AS score
  FROM passages WHERE passages MATCH ? AND document_id IN (SELECT id FROM documents WHERE searchable = 1) ORDER BY score LIMIT 18
`);

function splitText(text) {
  const chunks = [];
  let position = 0;
  while (position < text.length) {
    let end = Math.min(position + 920, text.length);
    if (end < text.length) {
      const boundary = text.lastIndexOf(' ', end);
      if (boundary > end - 140) end = boundary;
    }
    const chunk = text.slice(position, end).trim();
    if (chunk) chunks.push(chunk);
    if (end === text.length) break;
    const next = text.indexOf(' ', end - 115);
    position = next > position && next < end ? next + 1 : end;
  }
  return chunks;
}

export async function listDocuments() {
  if (!production) return list.all();
  return db.prepare('SELECT id,title,created,passages,searchable,original_key IS NOT NULL AS downloadable FROM documents ORDER BY created DESC,title').all();
}
export async function originalDocument(id) {
  if (!production) return null;
  return db.prepare('SELECT title,original_key,original_type FROM documents WHERE id=?').get(id);
}
async function setOriginal(id, original) {
  if (production && original) await db.prepare('UPDATE documents SET original_key=?, original_type=? WHERE id=?').run(original.key,original.type,id);
}

function documentTitle(name) {
  if (typeof name !== 'string' || !name.trim() || name.length > 220 || /[\x00-\x1f\x7f]/.test(name)) {
    throw new Error('Enter a document title under 220 characters.');
  }
  return name.trim();
}

function prepareDocument(pages, pdf) {
  const hash = createHash('sha256').update(JSON.stringify(pages)).digest('hex');
  const records = pages.flatMap((text, page) => splitText(text.replace(/\s+/gu, ' ').trim()).map(content => ({
    page: pdf ? page + 1 : null,
    content,
  })));
  if (!records.length) throw new Error('This file contains no searchable text.');
  return { hash, records };
}

async function indexDocument(id, title, records) {
  for (const [index, { page, content }] of records.entries()) await insertPassage.run(id, title, page, index + 1, content);
}

export async function addDocument(name, pages, pdf, original) {
  const title = documentTitle(name);
  const { hash, records } = prepareDocument(pages, pdf);
  return db.transaction(async () => {
    const duplicate = await existing.get(title, hash);
    if (duplicate) {
      const sameFile = production && original && (await findDocument.get(duplicate.id)).original_key === original.key;
      return { ...duplicate, duplicate: !sameFile };
    }
    const id = randomUUID();
    const created = Date.now();
    await insertDocument.run(id, title, hash, created, records.length);
    await indexDocument(id, title, records);
    await setOriginal(id, original);
    return { id, title, created, passages: records.length, duplicate: false };
  });
}

export async function editDocument(id, name, searchable, pages, pdf, original) {
  const title = documentTitle(name);
  if (typeof searchable !== 'boolean') throw new Error('Choose whether the document is searchable.');
  const replacement = pages ? prepareDocument(pages, pdf) : null;
  const result = await db.transaction(async () => {
    const current = production ? await db.prepare('SELECT * FROM documents WHERE id=? FOR UPDATE').get(id) : await findDocument.get(id);
    if (!current) throw new Error('Document not found.');
    const hash = replacement?.hash ?? current.hash;
    const passages = replacement?.records.length ?? current.passages;
    const duplicate = await existing.get(title, hash);
    if (duplicate && duplicate.id !== id) throw new Error('An identical document already has that title.');
    await updateDocument.run(title, hash, passages, Number(searchable), id);
    if (replacement) {
      await removePassages.run(id);
      await indexDocument(id, title, replacement.records);
      await setOriginal(id, original);
    } else if (title !== current.title) {
      await updatePassageTitle.run(title, id);
    }
    return { id, title, passages, searchable: Number(searchable), created: current.created, oldKey: original && original.key !== current.original_key ? current.original_key : null };
  });
  const { oldKey, ...view } = result;
  await removeOriginal(oldKey);
  return view;
}

export async function deleteDocument(id) {
  const row = await db.transaction(async () => {
    const current = production ? await db.prepare('SELECT * FROM documents WHERE id=? FOR UPDATE').get(id) : await findDocument.get(id);
    const deleted = (await removeDocument.run(id)).changes;
    if (deleted) await removePassages.run(id);
    return deleted ? current : null;
  });
  await removeOriginal(row?.original_key);
  return Boolean(row);
}

const common = new Set('a an and are as at about be been by can could did do does for from give had has have here how i in is it me my of on or our please says say should so tell than that the their them there these they this to us was were what when where which who why will with would you your document documents file files library information according uploaded'.split(' '));

function terms(text) {
  return [...new Set((text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])
    .filter(term => !common.has(term) && term.length < 60))].slice(0, 22);
}

export async function retrieve(messages) {
  const users = messages.filter(message => message.role === 'user');
  const question = (users.at(-1)?.content ?? '').split('\n\nReference file ')[0].slice(0, 4000);
  let words = terms(question);
  if (users.length > 1 && words.length < 5 && /\b(?:it|that|they|this|those|and|also|there|its)\b/i.test(question)) {
    words = [...new Set([...words, ...terms(users.at(-2).content.split('\n\nReference file ')[0].slice(0, 4000))])].slice(0, 22);
  }
  if (!words.length) return [];
  const matches = await search.all(words.map(word => '"' + word + '"').join(production ? ' | ' : ' OR '));
  const picked = [];
  const byDocument = new Map();
  for (const hit of matches) {
    const count = byDocument.get(hit.document_id) ?? 0;
    if (count >= 2 || picked.some(item => item.content === hit.content)) continue;
    byDocument.set(hit.document_id, count + 1);
    const { score, ...source } = hit;
    picked.push({ ...source, label: picked.length + 1 });
    if (picked.length === 4) break;
  }
  return picked;
}

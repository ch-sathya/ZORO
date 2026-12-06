import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = process.env.ZORO_DATA_DIR || fileURLToPath(new URL('./data/', import.meta.url));
mkdirSync(directory, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(join(directory, 'library.sqlite'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, hash TEXT NOT NULL,
    created INTEGER NOT NULL, passages INTEGER NOT NULL, UNIQUE(title, hash)
  );
  CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5(
    document_id UNINDEXED, title, page UNINDEXED, passage UNINDEXED, content,
    tokenize='porter unicode61 remove_diacritics 2'
  );
`);
if (!db.prepare('PRAGMA table_info(documents)').all().some(column => column.name === 'searchable')) {
  db.exec('ALTER TABLE documents ADD COLUMN searchable INTEGER NOT NULL DEFAULT 1');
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
const search = db.prepare(`
  SELECT document_id, title, page, passage, content, bm25(passages, 0, 0.6, 0, 0, 1.0) AS score
  FROM passages WHERE passages MATCH ? AND document_id IN (SELECT id FROM documents WHERE searchable = 1) ORDER BY score LIMIT 18
`);

function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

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

export function listDocuments() { return list.all(); }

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

function indexDocument(id, title, records) {
  records.forEach(({ page, content }, index) => insertPassage.run(id, title, page, index + 1, content));
}

export function addDocument(name, pages, pdf) {
  const title = documentTitle(name);
  const { hash, records } = prepareDocument(pages, pdf);
  return transaction(() => {
    const duplicate = existing.get(title, hash);
    if (duplicate) return { ...duplicate, duplicate: true };
    const id = randomUUID();
    const created = Date.now();
    insertDocument.run(id, title, hash, created, records.length);
    indexDocument(id, title, records);
    return { id, title, created, passages: records.length, duplicate: false };
  });
}

export function editDocument(id, name, searchable, pages, pdf) {
  const title = documentTitle(name);
  if (typeof searchable !== 'boolean') throw new Error('Choose whether the document is searchable.');
  const replacement = pages ? prepareDocument(pages, pdf) : null;
  return transaction(() => {
    const current = findDocument.get(id);
    if (!current) throw new Error('Document not found.');
    const hash = replacement?.hash ?? current.hash;
    const passages = replacement?.records.length ?? current.passages;
    const duplicate = existing.get(title, hash);
    if (duplicate && duplicate.id !== id) throw new Error('An identical document already has that title.');
    updateDocument.run(title, hash, passages, Number(searchable), id);
    if (replacement) {
      removePassages.run(id);
      indexDocument(id, title, replacement.records);
    } else if (title !== current.title) {
      updatePassageTitle.run(title, id);
    }
    return { id, title, passages, searchable: Number(searchable), created: current.created };
  });
}

export function deleteDocument(id) {
  return transaction(() => {
    const deleted = removeDocument.run(id).changes;
    if (deleted) removePassages.run(id);
    return Boolean(deleted);
  });
}

const common = new Set('a an and are as at about be been by can could did do does for from give had has have here how i in is it me my of on or our please says say should so tell than that the their them there these they this to us was were what when where which who why will with would you your document documents file files library information according uploaded'.split(' '));

function terms(text) {
  return [...new Set((text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])
    .filter(term => !common.has(term) && term.length < 60))].slice(0, 22);
}

export function retrieve(messages) {
  const users = messages.filter(message => message.role === 'user');
  const question = (users.at(-1)?.content ?? '').split('\n\nReference file ')[0].slice(0, 4000);
  let words = terms(question);
  if (users.length > 1 && words.length < 5 && /\b(?:it|that|they|this|those|and|also|there|its)\b/i.test(question)) {
    words = [...new Set([...words, ...terms(users.at(-2).content.split('\n\nReference file ')[0].slice(0, 4000))])].slice(0, 22);
  }
  if (!words.length) return [];
  const matches = search.all(words.map(word => '"' + word + '"').join(' OR '));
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

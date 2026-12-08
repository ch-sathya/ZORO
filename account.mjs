import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { pool, production, migrate } from './database.mjs';

const hash = process.env.ZORO_PASSWORD_HASH;
const secret = process.env.ZORO_SESSION_SECRET;
export const origin = process.env.ZORO_ORIGIN;
if (production && (!hash?.startsWith('$argon2id$') || !secret || secret.length < 32 || !/^https:\/\/[^/]+$/.test(origin || ''))) {
  throw new Error('Set an Argon2id password hash, a 32-character session secret and HTTPS ZORO_ORIGIN.');
}
const argon = production ? await import('argon2') : null;
const loginWindow = 60_000;
const cookie = '__Host-zoro';
const signature = value => createHmac('sha256', secret).update(hash + value).digest('base64url');
let attempts = [];
export async function login(password) {
  const now = Date.now();
  attempts = attempts.filter(time => time > now - loginWindow);
  if (attempts.length >= 8) return { limited: true };
  attempts.push(now);
  if (typeof password !== 'string' || password.length > 512 || !await argon.verify(hash, password)) return {};
  const value = (now + 7 * 86400_000) + '.' + randomUUID();
  return { cookie: cookie + '=' + value + '.' + signature(value) + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=604800' };
}
function sessionToken(request) {
  const token = request.headers.cookie?.split(';').map(item => item.trim())
    .find(item => item.startsWith(cookie + '='))?.slice(cookie.length + 1);
  const match = /^(\d{13}\.[a-f0-9-]{36})\.([\w-]{43})$/.exec(token || '');
  if (!match || Number(match[1].split('.')[0]) <= Date.now()) return null;
  return timingSafeEqual(Buffer.from(signature(match[1])), Buffer.from(match[2])) ? match[1] : null;
}

export async function authenticated(request) {
  if (!production) return true;
  const session = sessionToken(request);
  if (!session) return false;
  return !(await pool.query('SELECT 1 FROM revoked_sessions WHERE session=$1', [session])).rowCount;
}

export async function revokeSession(request) {
  const session = sessionToken(request);
  if (!session) return;
  await pool.query('DELETE FROM revoked_sessions WHERE expires <= $1', [Date.now()]);
  await pool.query('INSERT INTO revoked_sessions(session,expires) VALUES($1,$2) ON CONFLICT DO NOTHING',
    [session, Number(session.split('.')[0])]);
}

if (production) await migrate('owner:001', `
  CREATE TABLE IF NOT EXISTS owner_state(
    kind TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0, value JSONB NOT NULL
  );
  INSERT INTO owner_state(kind,value) VALUES ('settings','{}'),('chats','[]') ON CONFLICT DO NOTHING;
`);
if (production) await migrate('owner:002', `
  CREATE TABLE IF NOT EXISTS revoked_sessions(session TEXT PRIMARY KEY, expires BIGINT NOT NULL);
  CREATE INDEX IF NOT EXISTS revoked_sessions_expiry ON revoked_sessions(expires);
`);
export async function getState(kind) {
  return (await pool.query('SELECT revision, value FROM owner_state WHERE kind = $1', [kind])).rows[0];
}
export async function saveState(kind, body) {
  if (!Number.isSafeInteger(body?.revision) || !body.value || typeof body.value !== 'object') throw new Error('Provide data and its revision.');
  let value;
  if (kind === 'chats') {
    if (!Array.isArray(body.value) || body.value.length > 1000 || !body.value.every(chat =>
      chat && typeof chat.id === 'string' && typeof chat.title === 'string' && Array.isArray(chat.messages))) {
      throw new Error('Invalid chat history.');
    }
    value = body.value.filter(chat => !chat.temporary);
  } else {
    const input = body.value;
    const str = (value, length) => typeof value === 'string' ? value.slice(0, length) : '';
    value = {
      profile: { name: str(input.profile?.name,60), workspace: str(input.profile?.workspace,80) },
      privacy: { history: input.privacy?.history !== false, memory: input.privacy?.memory !== false },
      interface: {
        theme: ['light','system'].includes(input.interface?.theme) ? input.interface.theme : 'dark',
        font: ['serif','large'].includes(input.interface?.font) ? input.interface.font : 'sans',
        sidebar: input.interface?.sidebar === 'open' ? 'open' : 'closed',
        sound: input.interface?.sound === 'silent' ? 'silent' : 'device',
        motion: input.interface?.motion === 'reduce' ? 'reduce' : 'system',
        language: str(input.interface?.language,40), style:str(input.interface?.style,40),
        instructions:str(input.interface?.instructions,1500),
      },
      docs: input.docs !== false,
      provider: ['openai','compatible','ollama'].includes(input.provider) ? input.provider : undefined,
      profiles: Object.fromEntries(['openai','ollama','compatible'].map(id => [id, {
        model: str(input.profiles?.[id]?.model,200), tools: input.profiles?.[id]?.tools === true,
      }])),
      voice: ['af_heart','am_michael','piper'].includes(input.voice) ? input.voice : 'af_heart',
      style: ['natural', 'calm', 'brisk', 'custom'].includes(input.style) ? input.style : undefined,
      speed: Math.min(1.3, Math.max(.75, Number(input.speed) || 1)),
    };
  }
  return (await pool.query('UPDATE owner_state SET value=$1,revision=revision+1 WHERE kind=$2 AND revision=$3 RETURNING revision,value',
    [JSON.stringify(value),kind,body.revision])).rows[0];
}

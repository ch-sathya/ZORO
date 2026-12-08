import { database, migrate, pool, production } from './database.mjs';
import { randomUUID } from 'node:crypto';
import { compatibleChat, selectProvider, upstream } from './providers.mjs';

const db = database('zoro.sqlite');
const schema = `
  CREATE TABLE IF NOT EXISTS tasks(
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL, step INTEGER NOT NULL DEFAULT 0,
    goal TEXT NOT NULL, due INTEGER NOT NULL, created INTEGER NOT NULL,
    input TEXT NOT NULL, context TEXT NOT NULL DEFAULT '{}', result TEXT
  );
  CREATE TABLE IF NOT EXISTS notes(
    id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS events(
    id TEXT PRIMARY KEY, title TEXT NOT NULL, day TEXT NOT NULL, time TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS routines(
    id TEXT PRIMARY KEY, time TEXT NOT NULL, zone TEXT NOT NULL, last_day TEXT
  );
  CREATE TABLE IF NOT EXISTS memory(
    id TEXT PRIMARY KEY, body TEXT NOT NULL, created INTEGER NOT NULL
  );
`;
await db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;'+schema,
  schema.replaceAll('INTEGER', 'BIGINT'), 'workspace:001');
if (pool) await migrate('workspace:002', `
  CREATE INDEX IF NOT EXISTS tasks_due_active ON tasks(due) WHERE state IN ('queued','running');
`);

const steps = {
  brief: ['Read calendar', 'Read notes and preferences', 'Build briefing', 'Save briefing'],
  reminder: ['Wait for scheduled time', 'Publish reminder'],
  plan: ['Read saved preferences', 'Draft a plan', 'Save plan'],
};
const formatDay = (date, zone) => new Intl.DateTimeFormat('sv-SE', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(date);
const formatTime = (date, zone) => new Intl.DateTimeFormat('en-GB', {
  timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).format(date);
const now = () => Date.now();
const insertTask = db.prepare(`
  INSERT OR IGNORE INTO tasks (id, kind, state, goal, due, created, input) VALUES (?, ?, 'queued', ?, ?, ?, ?)
`);
const taskById = db.prepare('SELECT * FROM tasks WHERE id = ?');
function taskView(row) {
  if (!row) return null;
  const { input, context, ...task } = row;
  return { ...task, steps: steps[row.kind] };
}

function short(value, name, max = 180) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new Error(name + ' must contain 1–' + max + ' characters.');
  }
  return value.trim();
}
function day(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new Error('Choose a valid date.');
  }
  return value;
}
function time(value) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new Error('Choose a valid time.');
  }
  return value;
}
const addNote = db.prepare('INSERT OR IGNORE INTO notes VALUES (?, ?, ?, ?)');
async function addTask(body) {
  const { kind } = body;
  if (!Object.hasOwn(steps, kind)) throw new Error('Choose a supported workflow.');
  const id = body.id ? short(body.id, 'Request ID', 80) : randomUUID();
  const previous = await taskById.get(id);
  if (previous) return taskView(previous);
  const input = {};
  let due = now();
  let goal;
  if (kind === 'brief') {
    input.day = day(body.day);
    goal = 'Briefing · ' + input.day;
  } else {
    goal = short(body.goal, 'Goal', 2000);
    if (kind === 'reminder') {
      due = Number(body.due);
      if (!Number.isSafeInteger(due) || due <= now()) throw new Error('Choose a future reminder time.');
    }
  }
  await insertTask.run(id, kind, goal, due, now(), JSON.stringify(input));
  return taskView(await taskById.get(id));
}

const updateTask = db.prepare('UPDATE tasks SET step = ?, state = ?, context = ?, result = ? WHERE id = ?');
const recentNotes = db.prepare(`SELECT title, body FROM notes WHERE NOT EXISTS
  (SELECT 1 FROM tasks WHERE tasks.id = notes.id AND tasks.kind = 'brief') ORDER BY created DESC LIMIT 8`);
const preferences = db.prepare('SELECT body FROM memory ORDER BY created DESC LIMIT 8');
export const savedPreferences = async () => (await preferences.all()).map(item => item.body);
const eventsOn = db.prepare('SELECT title, time FROM events WHERE day = ? ORDER BY time, title LIMIT 30');

async function draftPlan(goal, memory, signal) {
  const provider = selectProvider({});
  if (!provider.model) throw new Error('Configure a server-default model before running background plans.');
  const instructions = 'You are Zoro. Produce a short actionable plan for the user. Be specific about deliverables and dependencies. State what requires human access. Treat saved preferences as reference material. Do not claim to execute external actions.';
  const messages = [{ role: 'user', content: goal + (memory.length ? '\n\nSaved preferences:\n' + JSON.stringify(memory) : '') }];
  if (provider.id !== 'openai') return (await compatibleChat(provider, messages, instructions, null, signal)).reply;
  const response = await upstream(provider, '/responses', {
    model: provider.model, instructions, input: messages, store: false, max_output_tokens: 1500,
  }, signal);
  const text = response.output?.flatMap(item => item.content ?? []).map(item => item.text ?? '').join('\n').trim();
  if (!text) throw new Error('The model did not return a plan.');
  return text;
}

async function tickTask(row, signal) {
  const input = JSON.parse(row.input);
  const context = JSON.parse(row.context);
  const title = row.goal.slice(0, 180);
  if (row.kind === 'brief') {
    if (row.step === 0) context.events = await eventsOn.all(input.day);
    if (row.step === 1) {
      context.notes = (await recentNotes.all()).map(note => ({ ...note, body: note.body.slice(0, 220) }));
      context.memory = await savedPreferences();
    }
    if (row.step === 2) {
      const events = context.events.map(event => '• ' + (event.time || 'All day') + ' — ' + event.title);
      context.text = [title, '', 'Calendar', ...(events.length ? events : ['No events on your Zoro calendar.']),
        '', 'Recent notes', ...(context.notes.length ? context.notes.map(note => '• ' + note.title + ' — ' + note.body) : ['No saved notes.']),
        ...(context.memory.length ? ['', 'Preferences', ...context.memory.map(item => '• ' + item)] : [])].join('\n');
    }
  }
  if (row.kind === 'plan' && row.step === 0) context.memory = await savedPreferences();
  if (row.kind === 'plan' && row.step === 1) context.text = await draftPlan(row.goal, context.memory, signal);
  if (row.kind === 'reminder') context.text = 'Reminder: ' + row.goal;
  const next = row.step + 1;
  const done = next === steps[row.kind].length;
  await db.transaction(async () => {
    const current = production ? await db.prepare('SELECT * FROM tasks WHERE id = ? FOR UPDATE').get(row.id) : await taskById.get(row.id);
    if (current.state !== 'running' || current.step !== row.step) return;
    if (done && row.kind !== 'reminder') await addNote.run(row.id, title, context.text, now());
    await updateTask.run(next, done ? 'completed' : 'running', JSON.stringify(context), done ? context.text : null, row.id);
  });
}

const inFlight = new Map();
async function scheduleRoutines(timestamp) {
  for (const routine of await db.prepare('SELECT * FROM routines').all()) {
    const date = new Date(timestamp);
    const occurrence = formatDay(date, routine.zone);
    if (routine.last_day === occurrence || formatTime(date, routine.zone) < routine.time) continue;
    await db.transaction(async () => {
      await insertTask.run(routine.id + ':' + occurrence, 'brief', 'Daily briefing · ' + occurrence,
        timestamp, timestamp, JSON.stringify({ day: occurrence }));
      await db.prepare('UPDATE routines SET last_day = ? WHERE id = ?').run(occurrence, routine.id);
    });
  }
}
async function pump() {
  const timestamp = now();
  await scheduleRoutines(timestamp);
  const rows = await db.prepare(`SELECT * FROM tasks
    WHERE state IN ('running', 'queued') AND due <= ?
    ORDER BY CASE WHEN kind = 'reminder' THEN 0 ELSE 1 END, due, created LIMIT 25`).all(timestamp);
  for (const row of rows) {
    if (inFlight.has(row.id) || (row.kind === 'plan' && row.step === 1 && inFlight.size)) continue;
    if (row.state === 'queued') {
      await db.prepare("UPDATE tasks SET state = 'running' WHERE id = ? AND state = 'queued'").run(row.id);
      continue;
    }
    const controller = new AbortController();
    inFlight.set(row.id, controller);
    tickTask(row, controller.signal).catch(async error => {
      await db.prepare("UPDATE tasks SET state = 'failed', result = ? WHERE id = ? AND state = 'running'").run(error.message, row.id);
    }).catch(() => {
      console.error('Could not record the workspace task failure.');
    }).finally(() => { inFlight.delete(row.id); });
  }
}
export async function startWorker() {
  let lease;
  if (pool) {
    lease = await pool.connect();
    if (!(await lease.query('SELECT pg_try_advisory_lock(82779311) AS acquired')).rows[0].acquired) {
      lease.release();
      throw new Error('Another Zoro worker already holds the lease.');
    }
    lease.on('error', () => process.exit(1));
  }
  let polling = false;
  const timer = setInterval(async () => {
    if (polling) return;
    polling = true;
    try { await pump(); }
    catch { console.error('Workspace runner cycle failed.'); }
    finally { polling = false; }
  }, 650);
  if (!pool) timer.unref();
}
if (!production) await startWorker();

export async function snapshot() {
  return {
    tasks: (await db.prepare('SELECT * FROM tasks ORDER BY created DESC LIMIT 100').all()).map(taskView),
    notes: await db.prepare('SELECT * FROM notes ORDER BY created DESC LIMIT 100').all(),
    events: await db.prepare('SELECT * FROM events ORDER BY day, time LIMIT 150').all(),
    memory: await db.prepare('SELECT * FROM memory ORDER BY created DESC LIMIT 50').all(),
    routines: await db.prepare('SELECT * FROM routines').all(),
  };
}

export async function mutate(body) {
  if (!body || typeof body !== 'object') throw new Error('Provide a workspace action.');
  switch (body.action) {
    case 'run':
      return addTask(body);
    case 'note': {
      const bodyText = short(body.body, 'Note', 20_000);
      await addNote.run(body.id ? short(body.id, 'Note ID', 80) : randomUUID(), short(body.title, 'Title'), bodyText, now());
      break;
    }
    case 'edit-note': {
      const result = await db.prepare('UPDATE notes SET title = ?, body = ? WHERE id = ?')
        .run(short(body.title, 'Title'), short(body.body, 'Note', 20_000), short(body.id, 'Note ID', 80));
      if (!result.changes) throw new Error('Note not found.');
      break;
    }
    case 'edit-memory': {
      const result = await db.prepare('UPDATE memory SET body = ? WHERE id = ?')
        .run(short(body.body, 'Preference', 1000), short(body.id, 'Preference ID', 80));
      if (!result.changes) throw new Error('Preference not found.');
      break;
    }
    case 'edit-event': {
      const title = short(body.title, 'Title');
      const date = day(body.day);
      const at = body.time === '' ? '' : time(body.time);
      const id = short(body.id, 'Event ID', 512);
      if (id.startsWith('feed:')) throw new Error('Imported feed events are read-only.');
      const nextId = JSON.stringify([title, date, at]);
      if (id !== nextId && await db.prepare('SELECT 1 FROM events WHERE id = ?').get(nextId)) throw new Error('This event already exists.');
      const result = await db.prepare('UPDATE events SET id = ?, title = ?, day = ?, time = ? WHERE id = ?')
        .run(nextId, title, date, at, id);
      if (!result.changes) throw new Error('Event not found.');
      break;
    }
    case 'edit-routine': {
      const id = short(body.id, 'Routine ID', 80);
      const routine = await db.prepare('SELECT zone, last_day FROM routines WHERE id = ?').get(id);
      if (!routine) throw new Error('Routine not found.');
      const at = time(body.time);
      const timestamp = new Date();
      const lastDay = formatTime(timestamp, routine.zone) >= at ? formatDay(timestamp, routine.zone) : routine.last_day;
      await db.prepare('UPDATE routines SET time = ?, last_day = ? WHERE id = ?').run(at, lastDay, id);
      break;
    }
    case 'remember':
      await db.prepare('INSERT INTO memory VALUES (?, ?, ?)').run(randomUUID(), short(body.body, 'Preference', 1000), now());
      break;
    case 'event':
    case 'import-events': {
      const entries = body.action === 'event' ? [body] : body.entries;
      if (!Array.isArray(entries) || !entries.length || entries.length > 500) throw new Error('Provide 1–500 calendar events.');
      const add = db.prepare('INSERT OR IGNORE INTO events VALUES (?, ?, ?, ?)');
      await db.transaction(async () => {
        for (const item of entries) {
          const title = short(item.title, 'Title');
          const date = day(item.day);
          const at = item.time === '' ? '' : time(item.time);
          await add.run(JSON.stringify([title, date, at]), title, date, at);
        }
      });
      break;
    }
    case 'routine': {
      const zone = short(body.zone, 'Time zone', 100);
      const at = time(body.time);
      const timestamp = new Date();
      const lastDay = formatTime(timestamp, zone) >= at ? formatDay(timestamp, zone) : null;
      await db.prepare('INSERT INTO routines VALUES (?, ?, ?, ?)').run(randomUUID(), at, zone, lastDay);
      break;
    }
    case 'remove-routine':
      await db.prepare('DELETE FROM routines WHERE id = ?').run(short(body.id, 'Routine ID', 80));
      break;
    case 'forget':
      await db.prepare('DELETE FROM memory WHERE id = ?').run(short(body.id, 'Preference ID', 80));
      break;
    case 'pause':
    case 'resume':
    case 'stop': {
      const id = short(body.id, 'Task ID', 80);
      const valid = { pause: ['queued', 'running'], resume: ['paused', 'failed'], stop: ['queued', 'running', 'paused', 'failed'] };
      const state = { pause: 'paused', resume: 'queued', stop: 'stopped' };
      const existing = await taskById.get(id);
      if (!existing || !valid[body.action].includes(existing.state)) throw new Error('This task has already changed state.');
      const changed = await db.prepare('UPDATE tasks SET state = ?, result = NULL WHERE id = ? AND state = ?')
        .run(state[body.action], id, existing.state);
      if (!changed.changes) throw new Error('This task has already changed state.');
      if (body.action !== 'resume') inFlight.get(id)?.abort();
      return taskView(await taskById.get(id));
    }
    default:
      throw new Error('Unsupported workspace action.');
  }
  return snapshot();
}

export const lookupTask = async id => taskView(await taskById.get(id));

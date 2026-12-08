import { createHash } from 'node:crypto';
import { pool, migrate } from './database.mjs';

const searchUrl = process.env.SEARXNG_URL;
const feedUrl = process.env.ZORO_CALENDAR_URL;
if (feedUrl && new URL(feedUrl).protocol !== 'https:') throw new Error('Calendar feeds require HTTPS.');
export const integrationStatus = { search: Boolean(searchUrl), calendar: Boolean(feedUrl && pool) };
async function bounded(response, limit) {
  if (!response.ok || !response.body) throw new Error('Integration service unavailable.');
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error('Integration response exceeded its size limit.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
export async function searchWeb(query, signal) {
  if (!searchUrl) throw new Error('Web search is not configured.');
  const endpoint = new URL('/search', searchUrl);
  endpoint.search = new URLSearchParams({q: query.slice(0, 300), format:'json'});
  const response = await fetch(endpoint, { redirect:'error', signal:AbortSignal.any([signal, AbortSignal.timeout(12_000)]) });
  const data = JSON.parse(await bounded(response, 1_000_000));
  const unique = new Set();
  const sources = [];
  for (const row of data.results || []) {
    const url = typeof row?.url === 'string' ? URL.parse(row.url) : null;
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || unique.has(url.href)) continue;
    unique.add(url.href);
    sources.push({title:String(row.title || url.href).slice(0,200),content:String(row.content || '').slice(0,650),url:url.href,label:sources.length+1});
    if(sources.length === 4) break;
  }
  return sources;
}
if (pool) await migrate('calendar:001', "CREATE TABLE IF NOT EXISTS calendar_sync (id INTEGER PRIMARY KEY, synced BIGINT, error TEXT)");
export const calendarStatus = async () => pool ? (await pool.query('SELECT synced,error FROM calendar_sync WHERE id=1')).rows[0] || {} : {};
export function startCalendar() {
  if (!integrationStatus.calendar) return;
  let busy = false;
  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      const ICAL = (await import('ical.js')).default;
      const response = await fetch(feedUrl, {redirect:'error',signal:AbortSignal.timeout(15000)});
      const root = new ICAL.Component(ICAL.parse(await bounded(response, 2_000_000)));
      for (const zone of root.getAllSubcomponents('vtimezone')) ICAL.TimezoneService.register(new ICAL.Timezone(zone));
      const now = new Date();
      const min = Date.now() - 86400_000;
      const max = Date.now() + 90 * 86400_000;
      const rows = [];
      const events = root.getAllSubcomponents('vevent').map(component => new ICAL.Event(component));
      for (const event of events.filter(event => !event.isRecurrenceException())) {
        for (const exception of events.filter(item => item.uid === event.uid && item.isRecurrenceException())) event.relateException(exception);
        const iterator = event.isRecurring() ? event.iterator() : null;
        for (let start = iterator ? iterator.next() : event.startDate, n = 0; start && n < 50000; start = iterator?.next(), n++) {
          if (start.toJSDate().getTime() > max) break;
          const occurrence = iterator ? event.getOccurrenceDetails(start) : {startDate:start,item:event};
          if (occurrence.item.component.getFirstPropertyValue('status') === 'CANCELLED') continue;
          const when = occurrence.startDate;
          if (when.toJSDate().getTime() < min) continue;
          const zone = process.env.TZ || 'UTC';
          const date = when.toJSDate();
          const day = when.isDate ? when.toString().slice(0,10) : new Intl.DateTimeFormat('sv-SE',{timeZone:zone}).format(date);
          const time = when.isDate ? '' : new Intl.DateTimeFormat('en-GB',{timeZone:zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(date);
          const id = 'feed:' + createHash('sha256').update(event.uid + start.toString()).digest('hex');
          rows.push([id,String(occurrence.item.summary || 'Calendar event').slice(0,180),day,time]);
        }
      }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("DELETE FROM events WHERE id LIKE 'feed:%'");
        for (const row of rows) await client.query('INSERT INTO events(id,title,day,time) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',row);
        await client.query('INSERT INTO calendar_sync VALUES (1,$1,NULL) ON CONFLICT(id) DO UPDATE SET synced=$1,error=NULL',[now.getTime()]);
        await client.query('COMMIT');
      } catch(error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    } catch {
      await pool.query("INSERT INTO calendar_sync VALUES (1,NULL,'Sync failed. Showing the last successful import.') ON CONFLICT(id) DO UPDATE SET error=excluded.error")
        .catch(() => {});
    } finally { busy = false; }
  }
  refresh();
  setInterval(refresh, 15 * 60_000);
}

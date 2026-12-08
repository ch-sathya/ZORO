import test from 'node:test';
import { createHmac } from 'node:crypto';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const base = process.env.ZORO_TEST_URL;
const origin = process.env.ZORO_TEST_ORIGIN || 'https://localhost';
test('production account, settings, stored uploads and worker', {skip: !base}, async () => {
  for (const path of ['/api/workspace', '/api/owner/settings', '/api/owner/chats', '/api/owner/export',
    '/api/owner/events', '/api/documents', '/api/documents/00000000-0000-0000-0000-000000000000/original']) {
    const anonymous = await fetch(base + path);
    assert.equal(anonymous.status, 401, path);
    assert.equal(anonymous.headers.get('cache-control'), 'no-store');
  }
  const signIn = await fetch(base + '/');
  assert.match(signIn.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(signIn.headers.get('strict-transport-security'), /max-age=31536000/);
  assert.match(await signIn.text(), /src="\/sign-in.js"/);
  assert.equal((await fetch(base + '/sign-in.js')).status, 200);
  const crossOrigin = await fetch(base+'/api/login',{method:'POST',headers:{origin:'https://invalid.example','content-type':'application/json'},body:'{}'});
  assert.equal(crossOrigin.status,403);
  const malformed = await fetch(base+'/api/login',{method:'POST',headers:{origin,'content-type':'application/json'},body:'{'});
  assert.equal(malformed.status,400);
  const signed = await fetch(base+'/api/login',{method:'POST',headers:{origin,'content-type':'application/json'},
    body:JSON.stringify({password:process.env.ZORO_TEST_PASSWORD})});
  assert.equal(signed.status,200);
  const cookie = signed.headers.get('set-cookie');
  assert.match(cookie,/^__Host-zoro=.*; Path=\/; HttpOnly; Secure; SameSite=Strict/);
  async function request(path, options={}) {
    return fetch(base+path,{...options,headers:{origin,cookie:cookie.split(';')[0],...options.headers}});
  }
  const token = '1000000000000.00000000-0000-4000-8000-000000000000';
  const expiredSignature = createHmac('sha256', process.env.ZORO_SESSION_SECRET)
    .update(process.env.ZORO_PASSWORD_HASH + token).digest('base64url');
  const expired = await request('/api/owner/settings', {headers:{cookie:`__Host-zoro=${token}.${expiredSignature}`}});
  assert.equal(expired.status, 401);
  const runner = await request('/runner.html');
  assert.match(runner.headers.get('content-security-policy'), /sandbox allow-scripts; frame-ancestors 'self'/);
  assert.match(await runner.text(), /connect-src 'none'/);
  async function put(path,body,method='PUT') {
    return request(path,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  }
  const settings = await request('/api/owner/settings').then(r=>r.json());
  const saved = await put('/api/owner/settings',{revision:settings.revision,value:{profile:{name:'Test owner'},privacy:{history:false,memory:false},docs:false,voice:'am_michael',speed:1.2,style:'custom'}});
  assert.equal(saved.status,200);
  const savedVoice = (await saved.json()).value;
  assert.equal(savedVoice.voice,'am_michael');
  assert.equal(savedVoice.style,'custom');
  assert.equal((await put('/api/owner/settings',{revision:settings.revision,value:{}})).status,409);
  const stream = await request('/api/owner/events');
  assert.match(stream.headers.get('content-type'),/text\/event-stream/);
  const reader = stream.body.getReader();
  let frame = '';
  while (!frame.includes('data: ')) frame += new TextDecoder().decode((await reader.read()).value);
  assert.match(frame,/"kind":"settings"/);
  await reader.cancel();
  const chats = await request('/api/owner/chats').then(r=>r.json());
  const chatResponse = await put('/api/owner/chats',{revision:chats.revision,value:[
    {id:'saved',title:'Saved',messages:[]},{id:'temp',title:'Ephemeral',messages:[],temporary:true},
  ]});
  assert.deepEqual((await chatResponse.json()).value.map(chat=>chat.id),['saved']);

  const body = 'Zoro production fixture ' + Date.now();
  const oversized = await request('/api/documents',{method:'POST',headers:{'content-type':'text/plain','x-document-name':'too-large.txt'},body:'z'.repeat(1_000_001)});
  assert.equal(oversized.status,422);
  assert.match(await oversized.text(),/too large/);
  const queued = await request('/api/documents',{method:'POST',headers:{'content-type':'text/plain','x-document-name':'queue-fixture.txt'},body});
  assert.equal(queued.status,202);
  const {job} = await queued.json();
  async function waitForIndex(id) {
    let finished;
    for (let i=0;i<25;i++) {
      finished = await request('/api/document-jobs/'+id).then(r=>r.json());
      if (finished.state==='done' || finished.state==='failed') break;
      await delay(400);
    }
    assert.equal(finished.state,'done',finished.error);
    return finished.result;
  }
  const indexed = await waitForIndex(job.id);
  const original = await request('/api/documents/'+indexed.id+'/original');
  assert.equal(await original.text(),body);
  assert.equal((await fetch(base+'/api/documents/'+indexed.id+'/original')).status,401);
  const doc = await request('/api/documents').then(r=>r.json());
  assert.equal(doc.documents.find(item=>item.id===indexed.id).downloadable,true);
  const replacement = 'Replacement narwhal fixture ' + Date.now();
  const updated = await request('/api/documents/'+indexed.id,{method:'PUT',
    headers:{'content-type':'text/plain','x-document-name':'replacement.txt','x-document-searchable':'true'},body:replacement});
  assert.equal(updated.status,202);
  await waitForIndex((await updated.json()).job.id);
  assert.equal(await request('/api/documents/'+indexed.id+'/original').then(r=>r.text()),replacement);
  const afterEdit = await request('/api/owner/export').then(r=>r.json());
  assert.deepEqual(afterEdit.workspace.passages.filter(p=>p.document_id===indexed.id).map(p=>p.content),[replacement]);
  assert.equal((await request('/api/documents/'+indexed.id,{method:'DELETE'})).status,200);
  assert.equal((await request('/api/documents/'+indexed.id+'/original')).status,404);
  const afterDelete = await request('/api/owner/export').then(r=>r.json());
  assert.ok(afterDelete.workspace.passages.every(p=>p.document_id!==indexed.id));

  const day = new Date().toISOString().slice(0,10);
  const taskId = 'brief-test-' + Date.now();
  const task = await put('/api/workspace',{action:'run',id:taskId,kind:'brief',day},'POST').then(r=>r.json());
  assert.equal(task.id,taskId);
  let status;
  for(let i=0;i<30;i++) {
    status = await request('/api/tasks/'+taskId).then(r=>r.json());
    if(status.state==='completed') break;
    await delay(400);
  }
  assert.equal(status.state,'completed');
  await put('/api/workspace',{action:'run',id:taskId,kind:'brief',day},'POST');
  const workspace = await request('/api/workspace').then(r=>r.json());
  assert.equal(workspace.notes.filter(note=>note.id===taskId).length,1);
  const logout = await request('/api/logout', {method:'POST'});
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await request('/api/owner/settings')).status, 401);
  const badLogin = () => fetch(base+'/api/login', {method:'POST', headers:{origin,'content-type':'application/json'},
    body:JSON.stringify({password:'wrong'})});
  for (let i=0;i<7;i++) assert.equal((await badLogin()).status, 401);
  assert.equal((await badLogin()).status,429);
});

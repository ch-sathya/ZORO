import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const base = process.env.ZORO_TEST_URL;
const origin = process.env.ZORO_TEST_ORIGIN || 'https://localhost';
test('production account, settings, stored uploads and worker', {skip: !base}, async () => {
  const anonymous = await fetch(base + '/api/workspace');
  assert.equal(anonymous.status,401);
  const crossOrigin = await fetch(base+'/api/login',{method:'POST',headers:{origin:'https://invalid.example','content-type':'application/json'},body:'{}'});
  assert.equal(crossOrigin.status,403);
  const signed = await fetch(base+'/api/login',{method:'POST',headers:{origin,'content-type':'application/json'},
    body:JSON.stringify({password:process.env.ZORO_TEST_PASSWORD})});
  assert.equal(signed.status,200);
  const cookie = signed.headers.get('set-cookie');
  assert.match(cookie,/Secure; SameSite=Strict/);
  async function request(path, options={}) {
    return fetch(base+path,{...options,headers:{origin,cookie:cookie.split(';')[0],...options.headers}});
  }
  async function put(path,body,method='PUT') {
    return request(path,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  }
  const settings = await request('/api/owner/settings').then(r=>r.json());
  const saved = await put('/api/owner/settings',{revision:settings.revision,value:{profile:{name:'Test owner'},privacy:{history:false,memory:false},docs:false,voice:'am_michael',speed:1.2}});
  assert.equal(saved.status,200);
  assert.equal((await saved.json()).value.voice,'am_michael');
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
  const queued = await request('/api/documents',{method:'POST',headers:{'content-type':'text/plain','x-document-name':'queue-fixture.txt'},body});
  assert.equal(queued.status,202);
  const {job} = await queued.json();
  let finished;
  for (let i=0;i<25;i++) {
    finished = await request('/api/document-jobs/'+job.id).then(r=>r.json());
    if (finished.state==='done' || finished.state==='failed') break;
    await delay(400);
  }
  assert.equal(finished.state,'done',finished.error);
  const original = await request('/api/documents/'+finished.result.id+'/original');
  assert.equal(await original.text(),body);
  assert.equal((await fetch(base+'/api/documents/'+finished.result.id+'/original')).status,401);
  const doc = await request('/api/documents').then(r=>r.json());
  assert.equal(doc.documents.find(item=>item.id===finished.result.id).downloadable,true);
  assert.equal((await request('/api/documents/'+finished.result.id,{method:'DELETE'})).status,200);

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
});

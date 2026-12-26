import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Portable } from '../dist/portable.js';
import { Snapshot } from '../dist/locator.js';
import { Broker } from '../dist/broker.js';
import { Action, Effect } from '../dist/protocol.js';

const origin = 'https://app.test';
const page = { sessionId: 'session-opaque', pageId: 'page-opaque' };
const fill = { op: 'fill', label: 'Search', input: 'query' };
const click = { op: 'click', role: 'button', name: 'Submit' };
const read = { op: 'read', selector: 'output', as: 'status' };
const notes = { goal: 'Find order status', rules: 'Only query once', next: 'Find form' };
const inputs = { query: 'private-482' };

function directory(t) {
  const root = mkdtempSync(join(tmpdir(), 'tether-task-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function fixture(root, identity = 'agent#1') {
  const broker = new Broker({}, root && join(root,'broker.json'));
  const calls = [];
  broker.host = { readyState: 1 };
  broker.clients.set(identity, {});
  broker.forward = async (method, p) => {
    assert.equal(p.goal, undefined);
    if (method === 'release') return {};
    return { pages: [{ pageId: page.pageId, url: origin + '/?s=private-url' }],
      status: 'approved', sessionId: page.sessionId };
  };
  broker.engine.step = async p => {
    calls.push(p.step.op);
    return p.step.op === 'read' ? {sideEffect:'none',text:'ok'} : {sideEffect:'applied'};
  };
  broker.engine.run = async (method,p,before) => {
    if (method === 'snapshot') return {url:origin,matched:true};
    before(method === 'fill' ? { label: fill.label } : { role: click.role, name: click.name }, origin);
    calls.push(method);
    return {sideEffect:'applied'};
  };
  const call = (method, params) => broker.handle(identity, {jsonrpc:'2.0', id:1, method, params});
  const grant = async (p = {}) => (await call('requestSession', {mode:'newGroup',url:origin,...p})).taskId;
  const resume = (taskId, extra) => call('trace', {op:'resume', taskId, ...extra});
  const batch = (seq, data) => call('execute', {...page,seq,...data});
  return {broker, calls, call, grant, resume, batch};
}

test('timed clicks include commit and broker costs while respecting observe:false', async t => {
  const f = fixture(directory(t));
  await f.grant();
  f.broker.engine.run = async (method,p,before) => {
    assert.equal(p.observe,false);
    before({role:'button',name:'Submit'}, origin);
    return {sideEffect:'applied',timing:{stages:{}}};
  };
  const r = await f.call('click',{...page,seq:1,ref:'abc',timing:true,observe:false});
  assert.ok(r.timing.stages.commit.ms>=0);
  assert.ok(r.timing.brokerMs>=0);
  assert.equal(r.nextSeq,2);
});

test('condition probes wait through blank tabs and recheck the committed destination', async t => {
  const f = fixture(directory(t));
  let url = 'about:blank', probes = 0;
  f.broker.forward = async () => ({pages:[{pageId:page.pageId,url}]});
  f.broker.engine.run = async () => { probes++; return {matched:true,url}; };
  const request = {...page,value:'button',condition:'hidden',timeoutMs:0};
  assert.equal((await f.call('wait',request)).passed,false);
  assert.equal(probes,0);
  setTimeout(()=>{url=origin;},40);
  assert.equal((await f.call('wait',{...request,timeoutMs:1500})).passed,true);
  assert.equal(probes,1);
  url='about:blank';
  f.broker.policy.check = (_who,_action,site)=>site===origin?Effect.Deny:Effect.Allow;
  setTimeout(()=>{url=origin;},40);
  await assert.rejects(f.call('wait',{...request,condition:'text',timeoutMs:1500}),/policy_denied/);
  assert.equal(probes,1);
});

test('ordinary fills and clicks survive repeated context loss, without field values, URLs or grants', async t => {
  const root = directory(t);
  const f = fixture(root);
  const taskId = await f.grant(notes);
  const r = await f.call('fill', {...page,seq:1,ref:'abc',input:'query',value:inputs.query});
  assert.equal(r.input, 'query');
  await f.call('click', {...page,seq:2,ref:'def',next:'Read the result'});
  await f.call('wait', {...page,condition:'text',value:'Done'});
  assert.doesNotMatch(JSON.stringify(await f.call('trace',{})), /private-482/);
  assert.equal((await f.resume(taskId)).nextSeq,3);
  await f.resume(taskId, {rules:'Never click again'});
  const other = fixture(root, 'other#2');
  await assert.rejects(other.resume(taskId), /task_not_found/);
  const next = fixture(root, 'agent#2');
  assert.deepEqual((await next.call('trace',{op:'tasks'})).ids,[taskId]);
  const recovered = await next.resume(taskId);
  assert.equal(recovered.goal,notes.goal);
  assert.equal(recovered.rules,'Never click again');
  assert.equal(recovered.next,'Read the result');
  assert.equal(recovered.needsBinding,true);
  assert.equal(recovered.steps,3);
  assert.equal(recovered.last[1].contains,true);
  await next.resume(taskId, {next:'Export'});
  const last = fixture(root, 'agent#3');
  await last.grant();
  const rebound = await last.resume(taskId, page);
  assert.equal(rebound.nextSeq,1);
  assert.equal(rebound.next,'Export');
  const exported = await last.call('preset', {op:'export',taskId});
  assert.match(exported.text, /getByLabel/);
  assert.match(exported.text, /getByRole/);
  const checkpoint = readdirSync(root,{recursive:true}).find(name => name.endsWith('.json'));
  assert.doesNotMatch(readFileSync(join(root,checkpoint),'utf8')+exported.text,/private-|opaque|abc|def"/);
  const replay = fixture(root,'agent#4');
  await replay.grant();
  const done = await replay.call('preset',{...page,seq:1,op:'run',taskId,inputs});
  assert.deepEqual(replay.calls,['fill','click','wait']);
  assert.equal(done.nextSeq,2);
  assert.notEqual(done.taskId,taskId);
});

test('unknown write stays pending until inspected, including across Broker restart', async t => {
  const root = directory(t);
  const f = fixture(root);
  const id = await f.grant(notes);
  f.broker.engine.step = async () => ({error:'outcome_unknown',sideEffect:'possible'});
  assert.equal((await f.batch(1,{steps:[click,read]})).pendingWrite,true);
  const next = fixture(root);
  await next.grant();
  assert.equal((await next.resume(id,page)).pendingWrite,true);
  await assert.rejects(next.batch(1,{continue:true}),/task_verify_pending_write/);
  await assert.rejects(next.call('trace',{op:'discard',taskId:id}),/task_cannot_discard/);
  await assert.rejects(next.call('click',{...page,seq:2,ref:'abc'}),/task_verify_pending_write/);
  assert.equal((await next.resume(id,{outcome:'applied'})).remaining,1);
  const done = await next.batch(3,{continue:true});
  assert.equal(done.data.status,'ok');
  assert.deepEqual(next.calls,['read']);
});

test('batch validates inputs, uses one seq, checks each permission and resumes from the refused step', async () => {
  const f = fixture();
  const id = await f.grant();
  assert.deepEqual((await f.batch(1,{steps:[fill,click]})).missing,['query']);
  let denied = Action.Click;
  f.broker.policy = {check:(_,action) => action === denied ? Effect.Deny : Effect.Allow};
  const params = {steps:[fill,click,read],inputs};
  const stopped = await f.batch(2,params);
  assert.equal(stopped.error,'policy_denied');
  assert.equal(stopped.pendingWrite,false);
  assert.equal(stopped.failedStep,2);
  assert.deepEqual(await f.batch(2,params),stopped);
  await assert.rejects(f.batch(2,{steps:[read]}), /request_conflict/);
  await assert.rejects(f.call('preset',{op:'export',taskId:id}), /task_incomplete/);
  assert.equal((await f.resume(id)).remaining,2);
  denied = Action.Observe;
  assert.equal((await f.batch(3,{continue:true})).failedStep,3);
  denied = Action.Execute;
  assert.equal((await f.batch(4,{continue:true})).error,'policy_denied');
  denied = '';
  const done = await f.batch(5,{continue:true});
  assert.equal(done.steps,3);
  assert.deepEqual(f.calls,['fill','click','read']);
  await assert.rejects(f.batch(6,{steps:[read],pageId:'other'}),/page_forbidden/);
  await assert.rejects(f.batch(7,{steps:[read],origin:'https://other.test'}),/task_origin_changed/);
});

test('portable steps reject refs, mixed targets, embedded values, and raw code', async () => {
  for (const value of [{...click,ref:'a'},{...fill,value:'secret'},{...read,role:'button',name:'x'},
    {...fill,input:'__proto__'},{...read,selector:'internal:role=button'}])
    assert.equal(Portable.Step.safeParse(value).success,false);
  const f = fixture();
  await assert.rejects(f.batch(1,{steps:[read],mode:'playwright',code:'return 0'}),/invalid_params/);
  await assert.rejects(f.resume('../bad'),/invalid_task_id/);
});

test('large reads stop at the response budget and do not repeat earlier steps', async () => {
  const f = fixture();
  await f.grant();
  f.broker.engine.step = async p => {
    f.calls.push(p.step.as);
    return {text:'x'.repeat(600),truncated:true,sideEffect:'none'};
  };
  const first = await f.batch(1,{steps:['a','b','c'].map(as=>({...read,as}))});
  assert.equal(first.more,true);
  assert.deepEqual(first.truncated,['a','b']);
  assert.equal((await f.batch(2,{continue:true})).steps,3);
  assert.deepEqual(f.calls,['a','b','c']);
});

test('brief snapshots fold repeated items while match can find the final one', () => {
  const raw = '- list:\n' + Array.from({ length: 20 }, (_, i) => '  - listitem:\n    - text: order ' + i).join('\n') + '\n- button "More"';
  const brief = Snapshot.brief(raw);
  assert.equal(brief.omitted, true);
  assert.match(brief.tree, /\+18/);
  assert.match(brief.tree, /More/);
  assert.doesNotMatch(brief.tree, /order 19/);
  assert.match(Snapshot.brief(raw, 'ORDER 19').tree, /order 19/);
});

test('polling preserves notes, replay leaves the original script intact on the same page', async () => {
  const f = fixture();
  const forward = f.broker.forward;
  f.broker.forward = async () => ({status:'pending',pendingId:'a'});
  await f.call('requestSession',{mode:'newGroup',url:origin,...notes});
  await f.call('approvalStatus',{pendingId:'a'});
  f.broker.forward = forward;
  const { taskId } = await f.call('approvalStatus',{pendingId:'a'});
  assert.equal((await f.resume(taskId)).goal, notes.goal);
  await f.batch(1,{steps:[read]});
  const run = await f.call('preset',{op:'run',taskId,...page,seq:2});
  assert.notEqual(run.taskId,taskId);
  assert.equal(run.steps,1);
  assert.equal((await f.call('preset',{op:'get',taskId})).steps.length,1);
  assert.equal((await f.call('trace',{op:'tasks'})).goals[taskId],notes.goal);
});

test('unresolved ordinary writes require verification and non-portable clicks prevent partial exports', async () => {
  const f = fixture();
  const taskId = await f.grant();
  f.broker.engine.run = async (method,p,before) => {
    before({selector:'#go'},origin);
    return {error:'outcome_unknown',sideEffect:'possible'};
  };
  const result = await f.call('click',{...page,seq:1,ref:'abc'});
  assert.equal(result.pendingWrite,true);
  await assert.rejects(f.batch(2,{steps:[read]}), /task_verify_pending_write/);
  await f.resume(taskId,{outcome:'applied'});
  f.broker.engine.run = async (method,p,before) => {
    before(undefined,origin);
    return {sideEffect:'applied'};
  };
  const gap = await f.call('click',{...page,seq:3,ref:'def'});
  assert.equal(gap.notPortable,'click');
  await assert.rejects(f.call('preset',{op:'export',taskId}), /task_not_portable/);
});

test('press and hover record, export and enforce the same policies in direct and batch mode', async t => {
  const f = fixture(directory(t));
  const taskId = await f.grant(notes);
  await f.call('hover', {...page, seq:1, ref:'def'});
  await f.call('press', {...page, seq:2, ref:'abc', key:'Enter'});
  const script = await f.call('preset',{op:'export',taskId});
  assert.match(script.text,/\.hover\(/);
  assert.match(script.text,/\.press\("Enter"/);
  assert.deepEqual((await f.resume(taskId)).last.map(s=>s.op),['hover','press']);
  await assert.rejects(f.call('press',{...page,seq:3,ref:'abc',key:'Control+v'}),/invalid_params/);
  for (const denied of [Action.Click, Action.Fill]) {
    const g = fixture(directory(t));
    await g.grant(notes);
    g.broker.policy.check = (_,a) => a === denied ? Effect.Deny : Effect.Allow;
    await assert.rejects(g.call('press',{...page,seq:1,ref:'abc',key:'Enter'}),/policy_denied/);
    if (denied === Action.Click) await assert.rejects(g.call('hover',{...page,seq:2,ref:'abc'}),/policy_denied/);
    const result = await g.batch(3,{steps:[{op:'press',key:'Enter',label:'Search'}]});
    assert.equal(result.error,'policy_denied');
    assert.deepEqual(g.calls,[]);
  }
});

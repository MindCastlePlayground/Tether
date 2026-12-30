import test from 'node:test';
import assert from 'node:assert/strict';
import { Broker } from '../dist/broker.js';
import { Action, Effect } from '../dist/protocol.js';

class Fixture {
  broker=new Broker({});
  constructor(){
    this.broker.host={readyState:1};
    this.broker.clients.set('agent#test',{});
    this.broker.forward=async(method)=>method==='listTabs'?{pages:[{pageId:'p',url:'https://allowed.test'}]}:{};
  }
  call(method,params){return this.broker.handle('agent#test',{jsonrpc:'2.0',id:1,method,params:{sessionId:'s',...params}});}
}

test('only automatic sessions share upload state and the write sequence with the same credential', async () => {
  const f = new Fixture();
  const owner = 'agent#test', helper = 'agent#helper', other = 'script#other';
  for (const id of [helper, other]) f.broker.clients.set(id, {});
  const page = {sessionId:'s',pageId:'p'};
  const pages = [{pageId:'p',url:'https://allowed.test'}];
  let revoked = false, automatic = true;
  f.broker.forward = async (method, p) => {
    if (method === 'requestSession') return {status:'approved', sessionId:'s', pages, automatic};
    if (p.clientId !== owner || revoked) throw Error('not_authorized');
    if (method === 'listTabs') return {pages};
    if (method === 'release') return {ok:true};
    assert.fail(method);
  };
  const call = (id,method,params) => f.broker.handle(id,{jsonrpc:'2.0',id:1,method,params});
  const writes = [];
  f.broker.engine.run = async (method,p) => {
    assert.equal(p.clientId, owner);
    writes.push(method);
    return method === 'uploadStart' ? {uploadId:'u'} : {sideEffect:'applied'};
  };
  await call(owner,'requestSession',{mode:'newGroup'});
  const start = {...page,seq:1,files:[{name:'proof.png',size:1}]};
  const {uploadId} = await call(owner,'uploadStart', start);
  const chunk = {...page,seq:2,uploadId,fileIndex:0,offset:0,data:'YQ=='};
  await call(helper,'uploadChunk', chunk);
  await call(owner,'uploadChunk', chunk);
  await assert.rejects(call(helper,'uploadChunk',{...chunk,data:'Yg=='}),/request_conflict/);
  const finish = {...page,seq:3,uploadId,selector:'#file'};
  await assert.rejects(call(other,'uploadFinish',finish),/not_authorized/);
  await assert.rejects(call(helper,'uploadFinish',{...finish,clientId:owner}),/invalid_request/);
  await assert.rejects(call(helper,'uploadFinish',{...finish,pageId:'wrong'}),/page_forbidden/);
  await call(helper,'uploadFinish',finish);
  assert.deepEqual(writes,['uploadStart','uploadChunk','uploadFinish']);
  assert.equal((await call(owner,'listTabs',{sessionId:'s'})).nextSeq,4);
  revoked = true;
  await assert.rejects(call(helper,'uploadFinish',finish),/not_authorized/);
  revoked = false;
  f.broker.policy.check = (_,action) => action === Action.Fill ? Effect.Deny : Effect.Allow;
  await assert.rejects(call(helper,'uploadStart',{...start,seq:4}),/policy_denied/);
  await call(owner,'release',{sessionId:'s',seq:5});
  await assert.rejects(call(helper,'listTabs',{sessionId:'s'}),/not_authorized/);
  automatic = false;
  await call(owner,'requestSession',{mode:'newGroup',automatic:true});
  await assert.rejects(call(helper,'listTabs',{sessionId:'s'}),/not_authorized/);
});

test('a disconnected helper cannot execute a queued write through the active owner', async () => {
  const {broker} = new Fixture();
  const helper = 'agent#helper';
  broker.clients.set(helper,{});
  broker.shared.set('s','agent#test');
  const pending = Promise.withResolvers();
  const ledger = {high:1, records:new Map(), tail:pending.promise};
  broker.ledger.set('agent#test/s',ledger);
  const write = broker.handle(helper,{jsonrpc:'2.0',id:1,method:'uploadDrop',
    params:{sessionId:'s',pageId:'p',uploadId:'u',seq:2}});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ledger.high,2);
  broker.clients.delete(helper);
  pending.resolve();
  await assert.rejects(write,/client_disconnected/);
});

test('dialog bypasses a blocked click while deduplication and subsequent write ordering remain intact',async()=>{
  const f=new Fixture();let unblock;const order=[];
  const blocked=new Promise(r=>unblock=r);
  f.broker.engine.run=async(method,p)=>{
    if(method==='click'){order.push('click');await blocked;order.push('clicked');return{sideEffect:'applied'};}
    if(method==='dialog'){if(p.action==='list')return{dialogs:[]};order.push('dialog');unblock();return{sideEffect:'applied'};}
    order.push('next');return{};
  };
  const click=f.call('click',{pageId:'p',seq:1,selector:'#alert'});
  await f.call('dialog',{pageId:'p',seq:2,action:'list'});
  await new Promise(r=>setTimeout(r,0));
  const dialog={pageId:'p',seq:3,action:'accept',dialogId:'d'};
  await f.call('dialog',dialog);
  await f.call('dialog',dialog);
  await f.call('uploadDrop',{pageId:'p',seq:4,uploadId:'u'});
  await click;
  assert.deepEqual(order,['click','dialog','clicked','next']);
});

test('popup discovery and adoption apply the candidate origin policy',async()=>{
  const f=new Fixture();let adopted=false;
  f.broker.policy={check:(_who,action,url)=>action===Action.Create&&url==='https://blocked.test'?Effect.Deny:Effect.Allow};
  f.broker.forward=async(method)=>{
    if(method==='popupCandidates')return{tabs:[{tabId:2,openerPageId:'p',url:'https://blocked.test'},{tabId:3,openerPageId:'p',url:'https://allowed.test'}]};
    if(method==='adoptPopup'){adopted=true;return{pageId:'new'};}
    return{};
  };
  assert.deepEqual((await f.call('popupCandidates',{})).tabs.map(t=>t.tabId),[3]);
  await assert.rejects(f.call('adoptPopup',{seq:1,tabId:2,openerPageId:'p'}),/policy_denied/);
  assert.equal(adopted,false);
  assert.equal((await f.call('adoptPopup',{seq:2,tabId:3,openerPageId:'p'})).pageId,'new');
});

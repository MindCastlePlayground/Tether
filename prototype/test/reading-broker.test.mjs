import test from 'node:test';
import assert from 'node:assert/strict';
import { Broker } from '../dist/broker.js';
import { Config } from '../dist/config.js';
import { Action, Brand, Effect, Find, Limit, Method, PUBLIC } from '../dist/protocol.js';
import { BridgeClient } from '../dist/client.js';

class Fixture {
  broker=new Broker({});
  url='https://allowed.test';
  reads=0;
  constructor(){
    this.broker.policy={check:(_id,action,url)=>action===Action.Observe&&url==='https://denied.test'?Effect.Deny:Effect.Allow};
    this.broker.forward=async()=>({pages:[{pageId:'p',url:this.url}]});
    this.broker.engine.run=async()=>{this.reads++;return{html:'<main>complete</main>'};};
  }
  call(method='html',params={}){return this.broker.handle('a#1',{jsonrpc:'2.0',id:1,method,params:{sessionId:'s',pageId:'p',...params}});}
}

test('text-only observe is absent from public API and SDK',async()=>{
  const f=new Fixture();
  assert.equal(PUBLIC.has('observe'),false);
  assert.equal(typeof BridgeClient.prototype.observe,'undefined');
  await assert.rejects(f.call('observe'),/invalid_request/);
  assert.equal(f.reads,0);
});

test('html applies observe policy before and after reading',async()=>{
  const f=new Fixture();
  assert.equal((await f.call()).html,'<main>complete</main>');
  f.url='https://denied.test';
  await assert.rejects(f.call(),/policy_denied/);
  assert.equal(f.reads,1);
  f.url='https://allowed.test';
  f.broker.engine.run=async()=>{f.url='https://denied.test';return{html:'private'};};
  await assert.rejects(f.call(),/policy_denied/);
});

test('html validates pagination and retains actionable capture errors',async()=>{
  const f=new Fixture();
  for(const p of [{offset:-1},{offset:1},{maxChars:30001},{maxChars:0},{captureId:''}])await assert.rejects(f.call('html',p),/invalid_params/);
  assert.equal(f.reads,0);
  f.broker.engine.run=async()=>{throw Error('html_capture_expired');};
  await assert.rejects(f.call('html',{captureId:'old',offset:20}),/html_capture_expired/);
});

test('reads reject an intentional blank page and probes keep it pending',async()=>{
  const f=new Fixture();f.url='about:blank';
  await assert.rejects(f.call('locate',{selector:'main'}),/page_not_ready/);
  assert.deepEqual(await f.call('locate',{selector:'main',[Find.Probe]:'hidden'}),{pending:true});
  assert.equal(f.reads,0);
});

test('a pending navigation resolves and reauthorizes the committed URL before a read',async()=>{
  for(const url of ['https://allowed.test','https://denied.test']){
    const f=new Fixture();let queries=0;
    f.broker.forward=async()=>({pages:[++queries===1
      ? {pageId:'p',url:'about:blank',pendingNavigation:true}
      : {pageId:'p',url}]});
    if(url==='https://denied.test')await assert.rejects(f.call('locate',{selector:'main'}),/policy_denied/);
    else assert.equal((await f.call('locate',{selector:'main'})).html,'<main>complete</main>');
    assert.ok(queries>=3);
    assert.equal(f.reads,url==='https://denied.test'?0:1);
  }
});

test('a navigation that ends on blank does not attach or keep polling',async()=>{
  const f=new Fixture();let queries=0;
  f.broker.forward=async()=>({pages:[{pageId:'p',url:'about:blank',...(++queries===1?{pendingNavigation:true}:{})}]});
  await assert.rejects(f.call('locate',{selector:'main'}),/page_not_ready/);
  assert.equal(queries,2);assert.equal(f.reads,0);
});

test('diagnose separates a stale extension build from a release mismatch and handles old extensions', async t => {
  const broker = new Broker({});
  const installed = Brand.Version + ' (20261223T120000)';
  t.mock.method(Config, 'extensionRelease', () => ({version:Brand.Version, build:installed}));
  const diagnose = async (build, version=Brand.Version) => {
    broker.forward = async () => ({ version, build });
    return broker.handle('agent#1',{jsonrpc:'2.0',id:1,method:'diagnose',params:{}});
  };
  const fresh = await diagnose(installed);
  assert.equal(fresh.buildMatch,true);
  assert.equal(fresh.extensionBuild,installed);
  const stale = await diagnose(Brand.Version + ' (20261223T110000)');
  assert.equal(stale.installedBuild,installed);
  assert.equal(stale.versionMatch,true);
  assert.equal(stale.buildMatch,false);
  assert.match(stale.hint,/reload/);
  assert.equal((await diagnose(undefined)).buildMatch,null);
  assert.equal((await diagnose(undefined,'0.2.0')).versionMatch,false);
});

test('only image capture has the shorter read deadline and forgets late results', async t => {
  const broker = new Broker({});
  broker.host={readyState:1,send(){}};
  t.mock.timers.enable({apis:['setTimeout']});
  const image=broker.forward(Method.CDP,{method:'Page.captureScreenshot'});
  const input=broker.forward(Method.CDP,{method:'Input.dispatchMouseEvent'});
  t.mock.timers.tick(Limit.ImageWait-1);
  assert.equal(broker.pending.size,2);
  t.mock.timers.tick(1);
  await assert.rejects(image,/image_timeout/);
  assert.equal(broker.pending.size,1);
  t.mock.timers.tick(Limit.Wait-Limit.ImageWait);
  await assert.rejects(input,/outcome_unknown/);
  assert.equal(broker.pending.size,0);
});

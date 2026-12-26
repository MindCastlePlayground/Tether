import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync}from'node:child_process';
import {existsSync,readFileSync}from'node:fs';
import {mkdtemp,rm,rmdir}from'node:fs/promises';
import {createServer}from'node:https';
import {once}from'node:events';
import {randomUUID}from'node:crypto';
import {tmpdir}from'node:os';
import {join}from'node:path';
import {fileURLToPath}from'node:url';
import WebSocket from 'ws';
import {Broker}from'../dist/broker.js';
import {Config}from'../dist/config.js';
import {BridgeClient}from'../dist/client.js';
import {TabTransport}from'../dist/engine.js';
let directory, cfg, base, broker;

test.before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'tether-transport-'));
  const windows = process.platform === 'win32';
  const runtimePython = fileURLToPath(new URL(windows ? '../.venv/Scripts/python.exe' : '../.venv/bin/python', import.meta.url));
  const python = existsSync(runtimePython) ? runtimePython : windows ? 'python' : 'python3';
  const scripts = fileURLToPath(new URL('../scripts/', import.meta.url));
  const pin = execFileSync(python, ['-B', '-c', `
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from setup import Setup
Setup.LOCAL = Path(sys.argv[2])
print(Setup.create_certificate(None))
`, scripts, directory], { encoding: 'utf8', windowsHide: true, timeout: 10_000 }).trim();
  const token = randomUUID();
  const certFile = join(directory, 'server.pem');
  cfg = { port: 0, keyFile: join(directory, 'server.key'), certFile,
    policyFile: join(directory, 'policy.json'), tokens: { script: Config.hash(token) } };
  broker = new Broker(cfg);
  await broker.start();
  const { port } = broker.servers[0].address();
  base = { url: `wss://127.0.0.1:${port}/bridge`, caFile: certFile, pin, token };
});

test.after(async () => {
  try { await broker?.stop(); }
  finally {
    if (directory) {
      await Promise.all(['server.key', 'server.pem'].map(file => rm(join(directory, file), { force: true })));
      await rmdir(directory);
    }
  }
});
test('transport replies after caller registers its protocol callback',async()=>{
 const t=new TabTransport(async()=>({}),{},{targetId:'T'},{product:'Chrome/1'});
 let registered=false;
 const reply=new Promise((resolve,reject)=>{t.onmessage=()=>registered?resolve():reject(Error('synchronous_response'));});
 t.send({id:1,method:'Browser.getVersion'});registered=true;
 await reply;t.close();
});
test('real TLS WSS client keeps authenticated connection across requests',async()=>{
 const c=new BridgeClient(base);try{assert.equal((await c.capabilities()).prototype,'M0');assert.equal((await c.capabilities()).prototype,'M0');}finally{c.close();await new Promise(r=>setTimeout(r,30));}
});
test('wrong token rejected',async()=>{
 const c=new BridgeClient({...base,token:'wrong'});
 try { await assert.rejects(c.capabilities(), {code:'authentication_failed'}); } finally { c.close(); }
});

test('diagnostics work offline and exported records survive reconnect under the same identity',async()=>{
 const first=new BridgeClient(base);
 await first.records({op:'clear'});
 const status=await first.diagnose();assert.equal(status.nativeHost,'disconnected');
 await assert.rejects(first.snapshot({sessionId:'s',pageId:'p'}));first.close();
 await new Promise(r=>setTimeout(r,30));
 const next=new BridgeClient(base);
 try{const report=JSON.parse((await next.records({op:'export'})).text);assert.ok(report.records.some(r=>r.method==='snapshot'&&r.status==='failed'));assert.ok(report.records.every(r=>!('params'in r)));}
 finally{next.close();}
});
test('wrong certificate pin rejected before authenticated upgrade', async t => {
  let upgrades = 0;
  const server = createServer({ key: readFileSync(cfg.keyFile), cert: readFileSync(cfg.certFile) });
  server.on('upgrade', (_, socket) => { upgrades++; socket.destroy(); });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const { port } = server.address();
  const c = new BridgeClient({ ...base, url: `wss://127.0.0.1:${port}/bridge`, pin: 'A'.repeat(43) + '=' });
  try {
    await assert.rejects(c.capabilities(), { code: 'tls_failed' });
    assert.equal(upgrades, 0);
  } finally { c.close(); }
});
test('webpage Origin rejected despite valid token', async t => {
  const ws = new WebSocket(base.url, { ...Config.connection(base), origin: 'http://127.0.0.1' });
  t.after(() => ws.terminate());
  await assert.rejects(once(ws, 'open'), /Unexpected server response: 403/);
});
test('public client cannot invoke cdp or inject clientId', async t => {
  const ws = new WebSocket(base.url, Config.connection(base));
  t.after(() => ws.terminate());
  await once(ws, 'open');
  for (const req of [{method:'cdp',params:{}}, {method:'requestSession',params:{mode:'newGroup',clientId:'host'}}]) {
    ws.send(JSON.stringify({jsonrpc:'2.0',id:randomUUID(),...req}));
    const [raw] = await once(ws, 'message');
    assert.equal(JSON.parse(raw).error.message, 'invalid_request');
  }
  ws.close();
  await once(ws, 'close');
});
test('browser-wide and unknown target commands rejected by in-process transport',async()=>{
 let forwarded=0;const t=new TabTransport(async()=>{forwarded++;return{}},{clientId:'A',sessionId:'S',pageId:'P'},{targetId:'T'},{product:'Chrome/1',userAgent:'Chrome'});
 for(const m of [{id:1,method:'Browser.close'},{id:2,sessionId:'foreign',method:'Runtime.evaluate'},{id:3,method:'Storage.getCookies'}]){const response=await new Promise(r=>{t.onmessage=r;t.send(m);});assert.ok(response.error);}assert.equal(forwarded,0);t.close();
});

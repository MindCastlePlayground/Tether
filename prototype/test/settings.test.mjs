import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../dist/client.js';
import { Settings } from '../dist/settings.mjs';
import { Views } from '../dist/views.js';

test('SDK resolves a global client or runtime and keeps explicit path and environment precedence', async t => {
  const root = mkdtempSync(join(tmpdir(),'tether-client-'));
  const env = process.env;
  t.after(() => { process.env = env; rmSync(root, { recursive:true, force:true }); });
  const file = join(root,'settings.json');
  process.env = {...env,TETHER_CONFIG_FILE:file};
  delete process.env.BB_CLIENT_CONFIG;
  const save = (name, port) => {
    const path = join(root,name);
    writeFileSync(path, JSON.stringify({url:'ws://127.0.0.1:'+port+'/bridge',transport:'loopback',token:'test'}));
    return path;
  };
  mkdirSync(join(root,'runtime','.local'),{recursive:true});
  const direct = save('runtime/.local/agent.json',18443);
  const override = save('script.json',18444);
  writeFileSync(file, JSON.stringify({runtime:'runtime'}));
  assert.equal(Settings.client(Settings.read()),direct);
  assert.match((await loadConfig()).url,/18443/);
  writeFileSync(file, JSON.stringify({runtime:'runtime',clientConfig:'script.json'}));
  assert.match((await loadConfig()).url,/18444/);
  process.env.BB_CLIENT_CONFIG = direct;
  assert.match((await loadConfig()).url,/18443/);
  assert.match((await loadConfig(override)).url,/18444/);
  delete process.env.BB_CLIENT_CONFIG;
  writeFileSync(file,'bad settings');
  await assert.rejects(loadConfig(),{code:'invalidConfig'});
});

test('the global snapshot budget also applies after writes and remains overridable per read', () => {
  const views = new Views(500);
  const page = {sessionId:'s',pageId:'p'};
  const first = views.prepare('snapshot',page);
  assert.equal(first.maxChars,500);
  views.finish('snapshot',first,{url:'https://example.test',tree:'one'});
  assert.equal(views.prepare('click',page).observe.maxChars,500);
  assert.equal(views.prepare('snapshot',{...page,maxChars:1200}).maxChars,1200);
  assert.equal(views.prepare('snapshot',{...page,compact:false}).maxChars,undefined);
});

import './sandbox.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Cli } from '../installer/cli.mjs';
import { Settings } from '../prototype/src/settings.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tether-settings-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  return {dir,file:join(dir,'global.json')};
}

test('user settings have one platform path and custom paths must be absolute', () => {
  assert.equal(Settings.file({},'linux'), join(homedir(),'.config','tether','config.json'));
  assert.equal(Settings.file({XDG_CONFIG_HOME:tmpdir()},'linux'),join(tmpdir(),'tether','config.json'));
  assert.equal(Settings.file({XDG_CONFIG_HOME:'relative'},'linux'),Settings.file({},'linux'));
  assert.equal(Settings.file({APPDATA:tmpdir()},'win32'),join(tmpdir(),'Tether','config.json'));
  assert.equal(Settings.file({},'win32'),join(homedir(),'AppData','Roaming','Tether','config.json'));
  assert.throws(() => Settings.file({TETHER_CONFIG_FILE:'config.json'}), /absolute/);
});

test('init creates settings once, path and dry-run never modify them', async t => {
  const {file,dir} = fixture(t);
  const config = ['--config',file];
  assert.equal(await Cli.main(['config','path',...config]),0);
  assert.equal(await Cli.main(['config','init','--dry-run',...config]),0);
  assert.equal(await Cli.main(['config','init','--runtime',dir,...config]),0);
  const original = readFileSync(file,'utf8');
  assert.deepEqual(JSON.parse(original),{...Settings.DEFAULTS,runtime:dir});
  await assert.rejects(Cli.main(['config','init',...config]), {code:'EEXIST'});
  assert.equal(readFileSync(file,'utf8'),original);
});

test('CLI and agent plans share file-relative runtime and credentials and honor explicit overrides', t => {
  const {file,dir} = fixture(t);
  writeFileSync(file,'\uFEFF'+JSON.stringify({language:'zh-CN', browser:'edge',runtime:'runtime',
    clientConfig:'clients/one.json', mcpProfile:'compact', scriptsDir:'scripts'}));
  const args = ['install','--config',file,'--agent','cursor','--scope','project','--project',dir];
  const {options} = Cli.parse([...args]);
  assert.equal(Cli.root(options),join(dir,'runtime'));
  assert.equal(options.browser,'edge');
  assert.equal(options.language,'zh-CN');
  assert.equal(options.clientConfig,join(dir,'clients','one.json'));
  const [plan] = Cli.plans(options,Cli.root(options));
  assert.deepEqual(JSON.parse(plan.text).mcpServers.tether.env,{TETHER_CONFIG_FILE:file});
  const explicit = Cli.parse([...args,'--home',dir,'--browser','chrome','--language','en']).options;
  assert.equal(explicit.runtime,undefined);
  assert.equal(explicit.language,'en');
  assert.equal(explicit.browser,'chrome');
  const [custom] = Cli.plans(explicit,Cli.root(explicit));
  assert.equal(JSON.parse(custom.text).mcpServers.tether.env.BB_CLIENT_CONFIG,join(dir,'runtime','.local','agent.json'));
  assert.equal(Settings.read(file).scriptsDir,join(dir,'scripts'));
});

test('bad or missing explicit settings do not turn into defaults or print configuration contents', t => {
  const {file} = fixture(t);
  assert.deepEqual(Settings.read(file,false),{});
  assert.throws(() => Cli.parse(['doctor','--config',file]),/Cannot read/);
  for (const text of ['{"token":"sensitive"', 'null', '[]','{"clientConfig":null}',
    '{"browserWake":"0"}','{"mcpProfile":"sensitive"}','{"snapshotMaxChars":0}','{"typo":123}']) {
    writeFileSync(file,text);
    assert.throws(() => Settings.read(file), e => /Invalid Tether configuration/.test(e.message) && !e.message.includes('sensitive'));
  }
});

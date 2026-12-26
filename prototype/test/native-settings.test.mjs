import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

class NativeProbe {
  constructor(t, installed = false) {
    this.dir = mkdtempSync(join(tmpdir(), 'tether-native-settings-'));
    const local = join(this.dir, '.local');
    mkdirSync(local);
    this.hostFile = join(local, 'host.json');
    writeFileSync(this.hostFile, JSON.stringify({ extensionId: 'test-extension', url: 'ws://127.0.0.1:1/bridge', transport: 'loopback', token: 'synthetic-token' }));
    writeFileSync(join(local, 'broker-state.json'), JSON.stringify({ mode: 'off', state: 'stopped', attempt: 0, retryAt: 0 }));
    this.settingsFile = join(this.dir, 'nested', 'settings.json');
    const env = { ...process.env, TETHER_CONFIG_FILE: this.settingsFile };
    if (installed) {
      delete env.TETHER_CONFIG_FILE;
      writeFileSync(join(this.dir, 'extension-location.json'), JSON.stringify({settingsFile:this.settingsFile}));
    }
    this.child = spawn(process.execPath, ['dist/host.js', this.hostFile, 'chrome-extension://test-extension/'], {
      cwd: process.cwd(),
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.stdout = Buffer.alloc(0);
    this.closed = once(this.child, 'close');
    this.frames = [];
    this.stderr = '';
    this.child.stdout.on('data', data => {
      this.stdout = Buffer.concat([this.stdout, data]);
      while (this.stdout.length >= 4) {
        const size = this.stdout.readUInt32LE(0);
        if (this.stdout.length < size + 4) break;
        this.frames.push(JSON.parse(this.stdout.subarray(4, size + 4).toString('utf8')));
        this.stdout = this.stdout.subarray(size + 4);
      }
    });
    this.child.stderr.on('data', data => { this.stderr += data.toString(); });
    t.after(() => this.close());
  }
  request(message) {
    const body = Buffer.from(JSON.stringify(message));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    this.child.stdin.write(Buffer.concat([header, body]));
  }
  async result(id) {
    const until = Date.now() + 3000;
    while (Date.now() < until) {
      const frame = this.frames.find(item => item.type === 'settings.result' && item.id === id);
      if (frame) return frame;
      if (this.child.exitCode !== null) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail(`No settings.result for ${id}; stderr=${this.stderr}`);
  }
  async close() {
    if (this.child.exitCode === null) this.child.kill();
    await this.closed;
    rmSync(this.dir, { recursive: true, force: true });
  }
}

test('native settings read, create, preserve relative paths, and detect external edits', { timeout: 10000 }, async t => {
  const probe = new NativeProbe(t);
  probe.request({ type: 'settings.request', id: 'initial', action: 'read' });
  const initial = await probe.result('initial');
  assert.deepEqual({ exists: initial.exists, values: initial.values }, { exists: false, values: {} });
  assert.equal(typeof initial.revision, 'string');

  const values = { mcpProfile: 'compact', snapshotMaxChars: 800, clientConfig: '../clients/test.json' };
  probe.request({ type: 'settings.request', id: 'save', action: 'save', revision: initial.revision, values });
  const saved = await probe.result('save');
  assert.equal(saved.exists, true);
  assert.equal(saved.file, probe.settingsFile);
  assert.deepEqual(saved.values, values);
  assert.deepEqual(JSON.parse(readFileSync(probe.settingsFile, 'utf8')), values);

  probe.request({ type: 'settings.request', id: 'reread', action: 'read' });
  const reread = await probe.result('reread');
  assert.deepEqual(reread.values, values);
  assert.equal(reread.revision, saved.revision);

  writeFileSync(probe.settingsFile, JSON.stringify({ ...values, mcpProfile: 'full' }));
  probe.request({ type: 'settings.request', id: 'conflict', action: 'save', revision: saved.revision, values });
  assert.equal((await probe.result('conflict')).error, 'conflict');
});

test('native settings use the installation path and never a path supplied in a message', async t => {
  const probe = new NativeProbe(t, true);
  probe.request({type:'settings.request',id:'installed',action:'read',file:probe.hostFile});
  const result = await probe.result('installed');
  assert.equal(result.file,probe.settingsFile);
  assert.equal(result.exists,false);
  probe.request({type:'settings.request',id:'create',action:'save',revision:result.revision,file:probe.hostFile,values:{language:'en'}});
  assert.equal((await probe.result('create')).file,probe.settingsFile);
  assert.equal(JSON.parse(readFileSync(probe.hostFile,'utf8')).extensionId,'test-extension');
  writeFileSync(probe.settingsFile, '{"token":"must-not-be-returned"}');
  probe.request({type:'settings.request',id:'broken',action:'read'});
  const invalid = await probe.result('broken');
  assert.equal(invalid.error,'invalid');
  assert.ok(!JSON.stringify(invalid).includes('must-not-be-returned'));
});

test('native settings rejects unknown, invalid, and credential fields without writing them', { timeout: 10000 }, async t => {
  const probe = new NativeProbe(t);
  probe.request({ type: 'settings.request', id: 'read', action: 'read' });
  const initial = await probe.result('read');
  for (const [id, values] of [
    ['unknown', { mcpProfile: 'compact', extra: true }],
    ['budget', { mcpProfile: 'compact', snapshotMaxChars: 0 }],
    ['credential', { mcpProfile: 'compact', token: 'must-not-be-written' }],
  ]) {
    probe.request({ type: 'settings.request', id, action: 'save', revision: initial.revision, values });
    const result = await probe.result(id);
    assert.equal(result.error, 'invalid');
    assert.ok(!existsSync(probe.settingsFile));
    assert.ok(!JSON.stringify(result).includes('must-not-be-written'));
  }
  assert.ok(!probe.stderr.includes('synthetic-token'));
});

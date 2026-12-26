import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Cli } from '../installer/cli.mjs';
import { runVersion } from '../scripts/version.mjs';

const files = [
  'package.json', 'prototype/package.json', 'prototype/extension/manifest.json',
  'prototype/src/protocol.ts', 'installer/constants.mjs', 'sandbox/constants.mjs', 'sandbox/compose.yaml',
];

test('current installer, runtime, extension, broker and sandbox versions agree', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const current = JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version;
  assert.equal(runVersion(root,['check']), 'Version ' + current + ': all 7 targets match');
});

test('the installer reports its version without starting setup or reading user settings', async t => {
  const output = [];
  t.mock.method(console, 'log', s => output.push(s));
  t.mock.method(Cli, 'parse', () => assert.fail('unexpected configuration lookup'));
  assert.equal(await Cli.main(['--version']), 0);
  const current = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url),'utf8')).version;
  assert.deepEqual(output, [current]);
});

function fixture(t, version = '3.6.0') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-version-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const contents = [
    JSON.stringify({ name: 'fixture', version }, null, 2) + '\r\n',
    JSON.stringify({ name: 'runtime', version }),
    JSON.stringify({ manifest_version: 3, version }),
    `export class Brand {\r\n  static readonly Version = '${version}';\r\n}\r\nexport class RPC {\r\n  static readonly Version = '2.0';\r\n}\r\n`,
    `export class Install {\n  static VERSION = '${version}';\n}\nexport class Other {\n  static VERSION = '1.2.3';\n}\n`,
    `export class Wire {\n  static Version = '${version}';\n}\n`,
    `services:\n  sandbox:\n    image: tether-sandbox:${version}\n`,
  ];
  for (const [i, file] of files.entries()) {
    const dest = path.join(dir, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, contents[i]);
  }
  const read = file => fs.readFileSync(path.join(dir, file), 'utf8');
  const write = (file, value) => fs.writeFileSync(path.join(dir, file), value);
  const run = (...args) => {
    try { return { status: 0, stdout: runVersion(dir, args) }; }
    catch (error) { return { status: 1, stderr: error.message }; }
  };
  return { dir, read, write, run, snapshot: () => files.map(read) };
}

test('release increments synchronize every target and preserve unrelated text', t => {
  for (const [level, expected] of [['patch', '3.6.5'], ['minor', '3.7.0'], ['major', '4.0.0']]) {
    const f = fixture(t, '3.6.4');
    assert.equal(f.run('check').status, 0);
    const before = f.snapshot();
    const result = f.run('bump', level);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(f.run('check').status, 0);
    assert.deepEqual(f.snapshot(), before.map(source => source.replace('3.6.4', expected)));
  }
});

test('reject invalid Chrome versions and overflowing increments', t => {
  for (const version of ['0.0.0', '03.6.0', '3.06.0', '3.6.00', '3.6', '3.6.0-beta', '65536.0.0', '1.65536.0', '1.0.65536']) {
    const f = fixture(t, version);
    const before = f.snapshot();
    assert.notEqual(f.run('check').status, 0, version);
    assert.notEqual(f.run('bump', 'patch').status, 0, version);
    assert.deepEqual(f.snapshot(), before);
  }
  const f = fixture(t, '65535.65535.65535');
  assert.equal(f.run('check').status, 0);
  const before = f.snapshot();
  for (const level of ['patch', 'minor', 'major', 'invalid']) assert.notEqual(f.run('bump', level).status, 0);
  assert.deepEqual(f.snapshot(), before);
});

test('reject mismatches, missing targets and duplicate targets before writing', t => {
  for (const change of [
    source => source.replace('3.6.0', '3.5.0'),
    source => source.replace('static Version', 'static Missing'),
    source => source.replace('static Version', "static Version = '3.6.0';\n  static Version"),
  ]) {
    const f = fixture(t);
    const file = 'sandbox/constants.mjs';
    f.write(file, change(f.read(file)));
    const before = f.snapshot();
    assert.notEqual(f.run('check').status, 0);
    assert.notEqual(f.run('bump', 'minor').status, 0);
    assert.deepEqual(f.snapshot(), before);
  }
});

test('an interrupted bump restores previous targets and removes its own temporary files', t => {
  const f = fixture(t);
  const before = f.snapshot();
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === path.join(f.dir, files[4])) throw new Error('fixture write failure');
    return rename(from, to);
  });
  const result = f.run('bump', 'minor');
  assert.match(result.stderr, /fixture write failure/);
  assert.deepEqual(f.snapshot(), before);
  assert.deepEqual(fs.readdirSync(f.dir, { recursive: true }).filter(name => name.endsWith('.tmp')), []);
});

test('an edit made during a bump is preserved during rollback', t => {
  const f = fixture(t);
  const before = f.snapshot();
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    rename(from, to);
    if (to === path.join(f.dir, files[1]) && f.read(files[1]).includes('3.7.0')) {
      f.write(files[0], f.read(files[0]) + ' ');
      f.write(files[2], f.read(files[2]) + ' ');
    }
  });
  const result = f.run('bump', 'minor');
  assert.match(result.stderr, /Concurrent edit/);
  before[0] = before[0].replace('3.6.0', '3.7.0') + ' ';
  before[2] += ' ';
  assert.deepEqual(f.snapshot(), before);
});

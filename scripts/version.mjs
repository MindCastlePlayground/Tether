import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jsonVersion = /"version"\s*:\s*"([^"]*)"/gd;
const targets = [
  { file: 'package.json', json: true },
  { file: 'prototype/package.json', json: true },
  { file: 'prototype/extension/manifest.json', json: true },
  { file: 'prototype/src/protocol.ts', scope: /^export class Brand \{[\s\S]*?^\}/gm, pattern: /static readonly Version = '([^']*)'/gd },
  { file: 'installer/constants.mjs', scope: /^export class Install \{[\s\S]*?^\}/gm, pattern: /static VERSION = '([^']*)'/gd },
  { file: 'sandbox/constants.mjs', scope: /^export class Wire \{[\s\S]*?^\}/gm, pattern: /static Version = '([^']*)'/gd },
  { file: 'sandbox/compose.yaml', pattern: /^[ \t]*image: tether-sandbox:([^\s]+)[ \t]*\r?$/gmd },
];

function unique(source, pattern, file) {
  const matches = [...source.matchAll(pattern)];
  if (matches.length !== 1) throw new Error(`${file}: expected one version target, found ${matches.length}`);
  return matches[0];
}

function readTarget(root, target) {
  const file = path.join(root, target.file);
  const source = fs.readFileSync(file, 'utf8');
  if (target.json) JSON.parse(source);
  let section = source;
  let offset = 0;
  if (target.scope) {
    const scope = unique(source, target.scope, target.file);
    section = scope[0];
    offset = scope.index;
  }
  const match = unique(section, target.pattern ?? jsonVersion, target.file);
  const [start, end] = match.indices[1];
  return { file, name: target.file, source, version: match[1], start: offset + start, end: offset + end };
}

function parseVersion(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error(`Invalid release version: ${version}`);
  }
  const parts = version.split('.').map(Number);
  if (parts.some(part => part > 65535) || parts.every(part => part === 0)) {
    throw new Error(`Invalid release version: ${version}`);
  }
  return parts;
}

function replaceFile(file, expected, source) {
  const temp = file + '.tether-temp-' + randomUUID() + '.tmp';
  const fd = fs.openSync(temp, 'wx', fs.statSync(file).mode);
  try {
    try { fs.writeFileSync(fd, source); }
    finally { fs.closeSync(fd); }
    if (fs.readFileSync(file, 'utf8') !== expected)
      throw new Error('Concurrent edit, leaving file alone: ' + file);
    fs.renameSync(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

export function runVersion(root, [command, level, ...extra]) {
  if (!((command === 'check' && level === undefined) ||
    (command === 'bump' && ['patch', 'minor', 'major'].includes(level))) || extra.length) {
    throw new Error('Usage: version.mjs check | bump patch|minor|major');
  }
  const files = targets.map(target => readTarget(root, target));
  const current = files[0].version;
  const parts = parseVersion(current);
  for (const file of files) {
    if (file.version !== current) throw new Error(`${file.name}: expected ${current}, found ${file.version}`);
  }
  if (command === 'check') {
    return `Version ${current}: all ${files.length} targets match`;
  }
  const index = { major: 0, minor: 1, patch: 2 }[level];
  parts[index]++;
  parts.fill(0, index + 1);
  const next = parts.join('.');
  parseVersion(next);
  // Validate and prepare every replacement before writing any file.
  const updates = files.map(file => ({
    file: file.file, original: file.source,
    source: file.source.slice(0, file.start) + next + file.source.slice(file.end),
  }));
  const written = [];
  try {
    for (const update of updates) {
      replaceFile(update.file, update.original, update.source);
      written.push(update);
    }
  } catch (error) {
    const failures = [error];
    for (const update of written.reverse()) {
      try {
        replaceFile(update.file, update.source, update.original);
      } catch (restoreError) { failures.push(restoreError); }
    }
    if (failures.length > 1) throw new AggregateError(failures, failures.map(e => e.message).join('\n'));
    throw error;
  }
  return `Version ${current} -> ${next}`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(runVersion(root, process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

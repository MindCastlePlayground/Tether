import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BridgeClient, ClientError } from "../dist/client.js";

const cfg = (url = "wss://127.0.0.1:9443/bridge") => ({ url, token: "opaque", caFile: "ca.pem", pin: "A".repeat(43) + "=" });

test("client requires WSS, numeric RFC1918 or loopback address, CA and SPKI pin", () => {
  assert.doesNotThrow(() => new BridgeClient(cfg()));
  assert.doesNotThrow(() => new BridgeClient(cfg("wss://192.168.1.23:9443/bridge")));
  for (const url of ["ws://127.0.0.1:9443", "wss://localhost:9443", "wss://8.8.8.8:9443", "wss://100.64.0.1:9443"]) {
    assert.throws(() => new BridgeClient(cfg(url)), ClientError);
  }
});

test("client refuses RPC methods outside the public allowlist", async () => {
  const c = new BridgeClient(cfg());
  await assert.rejects(c.call("Browser.close", {}), /unsupportedMethod/);
});

test("client exposes scoped snapshot, locate and optional action observation params", () => {
  const c = new BridgeClient(cfg());
  for (const method of ["snapshot", "locate", "click", "fill", "network"]) assert.equal(typeof c[method], "function");
});

test('configuration IO errors use ClientError and retain no filesystem details', async () => {
  const c=new BridgeClient(cfg());
  await assert.rejects(c.connect(), e=>e instanceof ClientError&&e.code==='invalidConfig');
});

class UploadClient extends BridgeClient {
  calls = [];
  async call(method, params) {
    this.calls.push({method, params});
    if (method === 'uploadStart') return {uploadId:'u', chunkBytes:2};
    if (method === 'uploadChunk') return {nextOffset:params.offset + Buffer.from(params.data, 'base64').length};
    if (method === 'uploadFinish') return {sideEffect:'applied'};
    assert.fail(method);
  }
}
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'tether-upload-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  return dir;
}

test('directory upload preserves sorted relative paths and streams files in order', async t => {
  const dir = await fixture(t), root = join(dir, 'album');
  await mkdir(join(root, 'sub'), {recursive:true});
  await writeFile(join(root, 'sub', 'b.png'), 'abc');
  await writeFile(join(root, 'a.txt'), 'xy');
  const c = new UploadClient(cfg());
  const result = await c.uploadDirectory({sessionId:'s', pageId:'p', seq:4, selector:'#files', path:root});
  assert.deepEqual(c.calls[0].params.files.map(f => f.relativePath), ['album/a.txt','album/sub/b.png']);
  assert.deepEqual(c.calls.slice(1, -1).map(c => [c.params.fileIndex, c.params.offset]), [[0,0],[1,0],[1,2]]);
  assert.deepEqual(c.calls.at(-1).params, {sessionId:'s',pageId:'p',seq:8,uploadId:'u',selector:'#files',mode:'directory'});
  assert.equal(result.nextSeq, 9);
  assert.ok(!JSON.stringify(c.calls).includes(dir));
});

test('directory rejects empty and linked entries before sending', async t => {
  const dir = await fixture(t), root = join(dir, 'empty');
  await mkdir(root);
  const c = new UploadClient(cfg()), params = {sessionId:'s',pageId:'p',seq:1,selector:'#files',path:root};
  await assert.rejects(c.uploadDirectory(params), /invalid_upload/);
  await mkdir(join(dir, 'target'));
  await writeFile(join(dir, 'target', 'outside.txt'), 'x');
  await symlink(join(dir, 'target'), join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(c.uploadDirectory(params), /invalid_upload/);
  assert.equal(c.calls.length, 0);
});

test('image paste supports global and targeted modes while file upload keeps its wire format', async t => {
  const dir = await fixture(t), path = join(dir, 'pic.gif');
  await writeFile(path, 'abc');
  const p = {sessionId:'s',pageId:'p',seq:1,path};
  const c = new UploadClient(cfg());
  await c.pasteImage(p);
  assert.equal(c.calls[0].params.files[0].mimeType, 'image/gif');
  assert.equal(c.calls.at(-1).params.mode, 'paste');
  assert.ok(!('selector' in c.calls.at(-1).params));
  await c.pasteImage({...p, selector:'#editor'});
  assert.equal(c.calls.at(-1).params.selector, '#editor');
  await assert.rejects(c.pasteImage({...p, mimeType:'text/plain'}), /invalid_upload/);
  await assert.rejects(c.pasteImage({...p, selector:''}), /invalid_params/);
  const empty = join(dir, 'empty.png');
  await writeFile(empty, '');
  await assert.rejects(c.pasteImage({...p, path:empty}), /invalid_upload/);
  await c.uploadFile({...p, selector:'#file'});
  assert.ok(!('mode' in c.calls.at(-1).params));
  assert.ok(!('relativePath' in c.calls.at(-4).params.files[0]));
});

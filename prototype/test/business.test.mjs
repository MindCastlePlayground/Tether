import test from 'node:test';
import assert from 'node:assert/strict';
import { Business, BusinessLimit, BusinessMethod } from '../dist/business.js';
import { BusinessApi } from '../dist/business-api.js';

class FileInput {
  type = 'file';
  isConnected = true;
  multiple = false;
  disabled = false;
  files = null;
  events = [];
  matches() { return this.disabled; }
  dispatchEvent(event) { this.events.push(event.type); }
}

class UploadPage {
  constructor() {
    this.file = new FileInput();
    this.loc = { count: async () => 1, elementHandle: async () => ({
      evaluateHandle: async (fn, arg) => {
        const state = fn(this.file, arg);
        return { evaluate: async (action, options) => action(state, options), dispose: async () => {} };
      },
      dispose: async () => {},
    }) };
  }
  locator() { return this.loc; }
  async evaluate(fn, arg) { return fn(arg); }
  on() {}
}

test('upload transfers bounded chunks and assembles a File without a large RPC argument', async t => {
  const previous = globalThis.HTMLInputElement;
  globalThis.HTMLInputElement = FileInput;
  t.after(() => { globalThis.HTMLInputElement = previous; });
  const prevTransfer = globalThis.DataTransfer;
  class Transfer { constructor(){this.items={add:x=>this.files.push(x)};this.files=[];} }
  globalThis.DataTransfer = Transfer;
  const bytes = Buffer.from(Array.from({length: 80_000}, (_, i) => i % 251));
  const page = new UploadPage();
  const business = new Business(page, 'key');
  try {
    const {uploadId, chunkBytes} = await business.run(BusinessMethod.UploadStart, {files:[{name:'fixture.bin',size:bytes.length,mimeType:'application/octet-stream'}]});
    assert.equal(chunkBytes, BusinessLimit.ChunkBytes);
    for(let offset=0;offset<bytes.length;){
      const part=bytes.subarray(offset,offset+chunkBytes);
      assert.ok(part.toString('base64').length<=32768);
      await business.run(BusinessMethod.UploadChunk,{uploadId,fileIndex:0,offset,data:part.toString('base64')});
      offset+=part.length;
    }
    const result=await business.run(BusinessMethod.UploadFinish,{uploadId,selector:'input[type=file]'});
    assert.equal(result.sideEffect,'applied');
    assert.equal(page.file.files[0].name,'fixture.bin');
    assert.deepEqual(Buffer.from(await page.file.files[0].arrayBuffer()),bytes);
    assert.deepEqual(page.file.events,['input','change']);
    const finish = async (count = 1, origin = 'https://site.test') => {
      const files = Array.from({length:count},()=>({name:'empty.txt',size:0}));
      const {uploadId} = await business.run(BusinessMethod.UploadStart,{files,origin:'https://site.test'});
      return business.run(BusinessMethod.UploadFinish,{uploadId,selector:'#file',origin});
    };
    await assert.rejects(finish(1, 'https://other.test'), /page_forbidden/);
    await assert.rejects(finish(2), /file_input_single/);
    page.file.disabled = true;
    await assert.rejects(finish(), /file_input_disabled/);
    page.file.disabled = false;
    page.file.isConnected = false;
    await assert.rejects(finish(), /file_input_not_applied/);
    assert.deepEqual(page.file.events,['input','change']);
  } finally {
    business.close();
    globalThis.DataTransfer=prevTransfer;
  }
});

test('directory uploads bind the root and relative paths to the selected input', async t => {
  const previous = { HTMLInputElement: globalThis.HTMLInputElement, DataTransfer: globalThis.DataTransfer };
  globalThis.HTMLInputElement = FileInput;
  globalThis.DataTransfer = class { files = []; items = { add: file => this.files.push(file) }; };
  t.after(() => Object.assign(globalThis, previous));
  const page = new UploadPage();
  const business = new Business(page, 'directory');
  t.after(() => business.close());
  const files = Array.from({length: 10}, (_, i) => ({name:'a.txt',relativePath:'root/' + i + '/a.txt',size:0}));
  const start = files => business.run('uploadStart', { files });
  for (const path of ['/a.txt', 'C:/a.txt', 'root/../a.txt', 'root//a.txt', 'root/b.txt', 'other/a.txt', undefined, files[0].relativePath]) {
    await assert.rejects(start([files[0], {...files[1], relativePath:path}]), /invalid_upload_path/);
  }
  const conflict = {...files[0], relativePath: 'root/0/a.txt/a.txt'};
  await assert.rejects(start([files[0], conflict]), /invalid_upload_path/);
  await assert.rejects(start([conflict, files[0]]), /invalid_upload_path/);
  await assert.rejects(start(files.map(({name,size}) => ({name,size}))), /invalid_upload/);
  const finish = async () => {
    const { uploadId, chunkBytes } = await start(files);
    assert.equal(chunkBytes, BusinessLimit.DirectoryChunkBytes);
    return business.run('uploadFinish', {uploadId, selector:'#folder', mode:'directory'});
  };
  await assert.rejects(finish(), /file_input_directory_mismatch/);
  page.file.webkitdirectory = true;
  const result = await finish();
  assert.deepEqual(page.file.files.map(f => f.webkitRelativePath), files.map(f => f.relativePath));
  assert.deepEqual(result.files.map(f => f.relativePath), files.map(f => f.relativePath));
  assert.deepEqual(page.file.events, ['input','change']);
});

test('only image paste permits an omitted selector and it cannot cross origins', async t => {
  const args = {sessionId:'s',pageId:'p',seq:3,uploadId:'u'};
  const valid = extra => BusinessApi.valid('uploadFinish', {...args, ...extra});
  assert.throws(() => valid({}), /invalid_params/);
  assert.throws(() => valid({mode:'directory'}), /invalid_params/);
  assert.throws(() => valid({mode:'paste', selector:'  '}), /invalid_params/);
  valid({mode:'paste'});
  const business = new Business(new UploadPage(), 'paste');
  t.after(() => business.close());
  const paste = async (mimeType, origin) => {
    const {uploadId} = await business.run('uploadStart',{origin:'https://example.org',files:[{name:'a.png',size:1,mimeType}]});
    await business.run('uploadChunk',{uploadId,fileIndex:0,offset:0,data:'YQ=='});
    return business.run('uploadFinish',{uploadId,mode:'paste',origin});
  };
  await assert.rejects(paste('text/plain','https://example.org'), /invalid_paste_image/);
  await assert.rejects(paste('image/png','https://other.test'), /page_forbidden/);
});

test('paste delivers one image to the selected or focused element and reports cancellation', async t => {
  const page = new UploadPage();
  const business = new Business(page, 'image');
  const body = new FileInput();
  const globals = {
    HTMLElement: FileInput,
    document: {body, activeElement: body},
    DataTransfer: class { files = []; items = { add: file => this.files.push(file) }; },
    ClipboardEvent: class extends Event {
      constructor(type, options) { super(type, options); this.clipboardData = options.clipboardData; }
    },
  };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  t.after(() => {
    business.close();
    for (const key of Object.keys(globals)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else delete globalThis[key];
    }
  });
  page.file.focus = () => { page.file.focused = true; };
  page.file.dispatchEvent = e => { e.preventDefault(); page.file.events.push(e); };
  const paste = async selector => {
    const {uploadId} = await business.run('uploadStart', {files:[{name:'clip.png',mimeType:'image/png',size:3}]});
    await business.run('uploadChunk',{uploadId,fileIndex:0,offset:0,data:'YWJj'});
    return business.run('uploadFinish', {uploadId, mode:'paste', selector});
  };
  assert.equal((await paste('#editor')).defaultPrevented, true);
  assert.equal(page.file.focused, true);
  const [event] = page.file.events;
  assert.ok(event.bubbles && event.composed && event.cancelable);
  assert.equal(event.clipboardData.files[0].type, 'image/png');
  assert.equal(await event.clipboardData.files[0].text(), 'abc');
  assert.equal((await paste()).defaultPrevented, false);
  assert.deepEqual(body.events, ['paste']);
  assert.equal(page.file.events.length, 1);
});

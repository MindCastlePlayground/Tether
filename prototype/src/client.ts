import { lstat, open, readdir, readFile, stat } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { BusinessLimit, BusinessMethod, UploadMode } from './business.js';
import type { PortableStep } from './portable.js';
import type { NetworkParams, WaitParams, RecordsParams } from './client-constants.js';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { Config } from './config.js';
import { Settings } from './settings.mjs';
import { Rpc, type Method } from './client-constants.js';
type ElementParams = {
  timing?: boolean; sessionId: string; pageId: string; seq: number;
  selector?: string; ref?: string; next?: string;
};
type Observation = false | {
  scope?: string; scopeRef?: string; maxChars?: number; match?: string | string[];
  compact?: boolean; refs?: boolean;
};
type UploadParams = {sessionId:string; pageId:string; seq:number; path:string};
type UploadSource = {path:string; name:string; size:number; mimeType?:string; relativePath?:string; noFollow?:boolean};
const ImageTypes: Record<string,string> = {
  '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp',
  '.gif':'image/gif', '.bmp':'image/bmp',
};
const fileError = () => new ClientError('file_read_failed');
const validName = (name:string) => !!name && name !== '.' && name !== '..' &&
  name.length <= BusinessLimit.Name && !/[\\/\x00-\x1f]/.test(name);
export type ClientConfig = {url:string;token:string} & (
  {transport?:undefined;caFile:string;pin:string} | {transport:'loopback';caFile?:never;pin?:never}
);
export class ClientError extends Error {
  constructor(readonly code:string, readonly rpcCode?:number){super(code);this.name='ClientError';}
}
export class BridgeClient {
  onDisconnect?: () => void;
  private ws?:WebSocket;private opening?:Promise<void>;
  private pending=new Map<string,{resolve:(v:any)=>void;reject:(e:Error)=>void;timer:NodeJS.Timeout}>();
  constructor(readonly config:ClientConfig){BridgeClient.validate(config);}
  static validate(c:ClientConfig):void{
    try{Config.endpoint(c);}catch{throw new ClientError('invalidConfig');}
  }
  async connect():Promise<void>{
    if(this.ws?.readyState===WebSocket.OPEN)return;
    if(this.opening)return this.opening;
    this.opening=Config.prepare(this.config).then(()=>new Promise<void>((resolve,reject)=>{
      const ws=new WebSocket(this.config.url,Config.connection(this.config));this.ws=ws;
      const timer=setTimeout(()=>{ws.terminate();reject(new ClientError('connectionTimeout'));},10000);
      ws.once('open',()=>{clearTimeout(timer);resolve();});
      ws.on('error',(error)=>{clearTimeout(timer);const e=error as NodeJS.ErrnoException;const msg=error.message;const code=/CERT|certificate|self signed|unable to verify|pin_mismatch/i.test(msg)?'tls_failed':/server response: 403/i.test(msg)?'authentication_failed':/server response: 409/i.test(msg)?'broker_busy':['ECONNREFUSED','EHOSTUNREACH','ENETUNREACH'].includes(e.code??'')?'broker_unavailable':'connectionFailed';reject(new ClientError(code));});
      ws.on('close',()=>{this.opening=undefined;this.ws=undefined;for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(new ClientError('connectionClosed'));}this.pending.clear();this.onDisconnect?.();});
      ws.on('message',data=>{try{const m=JSON.parse(data.toString());const p=this.pending.get(m.id);if(!p)return;this.pending.delete(m.id);clearTimeout(p.timer);if(m.error)p.reject(new ClientError(m.error.message,m.error.code));else p.resolve(m.result);}catch{ws.close(1008);}});
    })).catch(e=>{this.opening=undefined;throw e instanceof ClientError?e:new ClientError('invalidConfig');});return this.opening;
  }
  async call<T=any>(method:Method,params:Record<string,unknown>):Promise<T>{
    if(!(Rpc.METHODS as readonly string[]).includes(method))throw new ClientError('unsupportedMethod');
    await this.connect();const id=randomUUID();return new Promise<T>((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(new ClientError('outcome_unknown'));},method==='preset'?120000:25000);
      this.pending.set(id,{resolve,reject,timer});this.ws!.send(JSON.stringify({jsonrpc:Rpc.JSONRPC,id,method,params}));
    });
  }
  close():void{this.ws?.close();}
  requestSession(p:{mode:'newGroup'|'attachExisting';url?:string;tabId?:number;groupName?:string;goal?:string;rules?:string;next?:string}){return this.call('requestSession',p);}
  availableTabs(){return this.call('availableTabs',{});}
  reloadExtension(p:{extensionId:string}){return this.call(Rpc.RELOAD_EXTENSION,p);}
  approvalStatus(p:{pendingId:string}){return this.call('approvalStatus',p);}
  listTabs(p:{sessionId:string}){return this.call('listTabs',p);}
  /** Read on the calling machine. Local paths never leave the client. */
  async uploadFile(p: UploadParams & {selector:string; mimeType?:string}) {
    this.checkUpload(p, p.selector, true);
    const source = await this.fileSource(p.path, p.mimeType);
    return this.sendFiles(p, [source], p.selector);
  }
  async pasteImage(p: UploadParams & {selector?:string; mimeType?:string}) {
    this.checkUpload(p, p.selector, false);
    const mimeType = p.mimeType ?? ImageTypes[extname(p.path).toLowerCase()];
    if (!mimeType || !/^image\/[a-z0-9][a-z0-9.+-]*$/i.test(mimeType) || mimeType.length > BusinessLimit.Mime)
      throw new ClientError('invalid_upload');
    const source = await this.fileSource(p.path, mimeType);
    if (!source.size) throw new ClientError('invalid_upload');
    return this.sendFiles(p, [source], p.selector, UploadMode.Paste);
  }
  async uploadDirectory(p: UploadParams & {selector:string}) {
    this.checkUpload(p, p.selector, true);
    const root = resolve(p.path);
    const rootName = basename(root);
    if (!validName(rootName) || rootName.includes(':')) throw new ClientError('invalid_upload');
    const files: UploadSource[] = [];
    const walk = async (path:string, relativePath:string):Promise<void> => {
      if (relativePath.length > BusinessLimit.Path) throw new ClientError('invalid_upload');
      const info = await lstat(path).catch(() => { throw fileError(); });
      if (!info.isDirectory() || info.isSymbolicLink()) throw new ClientError('invalid_upload');
      const names = await readdir(path).catch(() => { throw fileError(); });
      names.sort();
      for (const name of names) {
        const child = join(path, name);
        const relative = relativePath + '/' + name;
        if (!validName(name) || name.includes(':') || relative.length > BusinessLimit.Path) throw new ClientError('invalid_upload');
        const entry = await lstat(child).catch(() => { throw fileError(); });
        if (entry.isSymbolicLink()) throw new ClientError('invalid_upload');
        if (entry.isDirectory()) await walk(child, relative);
        else {
          if (!entry.isFile() || entry.size > BusinessLimit.FileBytes || files.length >= BusinessLimit.DirectoryFiles)
            throw new ClientError('invalid_upload');
          files.push({path:child, name, relativePath:relative, size:entry.size,
            mimeType:ImageTypes[extname(name).toLowerCase()], noFollow:true});
        }
      }
    };
    await walk(root, rootName);
    if (!files.length) throw new ClientError('invalid_upload');
    return this.sendFiles(p, files, p.selector, UploadMode.Directory);
  }
  private checkUpload(p:UploadParams, selector:string|undefined, required:boolean) {
    if ((required && selector === undefined) ||
        (selector !== undefined && (typeof selector !== 'string' || !selector.trim() || selector.length > 2000)) ||
        !Number.isSafeInteger(p.seq) || p.seq < 1 || typeof p.path !== 'string' || !p.path || p.path.includes('\0'))
      throw new ClientError('invalid_params');
  }
  private async fileSource(path:string, mimeType?:string):Promise<UploadSource> {
    const name = basename(path);
    if (!validName(name)) throw new ClientError('invalid_upload');
    const info = await stat(path).catch(() => { throw fileError(); });
    if (!info.isFile() || info.size > BusinessLimit.FileBytes) throw new ClientError('invalid_upload');
    return {path, name, size:info.size, mimeType:mimeType ?? ImageTypes[extname(name).toLowerCase()]};
  }
  private async sendFiles(p:UploadParams, files:UploadSource[], selector?:string, mode?:UploadMode) {
    if (files.reduce((sum, f) => sum + f.size, 0) > BusinessLimit.UploadBytes)
      throw new ClientError('invalid_upload');
    const {sessionId, pageId} = p;
    let seq = p.seq;
    const {uploadId, chunkBytes} = await this.call(BusinessMethod.UploadStart, {
      sessionId, pageId, seq:seq++, files:files.map(({name, size, mimeType, relativePath}) =>
        ({name, size, mimeType, ...(relativePath === undefined ? {} : {relativePath})})),
    });
    const maxChunk = mode === UploadMode.Directory ? BusinessLimit.DirectoryChunkBytes : BusinessLimit.ChunkBytes;
    if (!uploadId || !Number.isSafeInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > maxChunk)
      throw new ClientError('invalid_response');
    const buffer = Buffer.alloc(chunkBytes);
    for (const [fileIndex, source] of files.entries()) {
      const flags = fsConstants.O_RDONLY | (source.noFollow ? fsConstants.O_NOFOLLOW : 0);
      const file = await open(source.path, flags).catch(() => { throw fileError(); });
      try {
        const info = await file.stat().catch(() => { throw fileError(); });
        if (!info.isFile() || info.size !== source.size) throw new ClientError('invalid_upload');
        for (let offset = 0; offset < source.size;) {
          const {bytesRead} = await file.read(buffer, 0, Math.min(chunkBytes, source.size - offset), offset)
            .catch(() => { throw fileError(); });
          if (!bytesRead) throw fileError();
          const {nextOffset} = await this.call(BusinessMethod.UploadChunk, {
            sessionId, pageId, seq:seq++, uploadId, fileIndex, offset, data:buffer.toString('base64', 0, bytesRead),
          });
          if (nextOffset !== offset + bytesRead) throw new ClientError('invalid_response');
          offset = nextOffset;
        }
      } finally { await file.close().catch(() => { throw fileError(); }); }
    }
    const result = await this.call(BusinessMethod.UploadFinish, {
      sessionId, pageId, seq:seq++, uploadId, ...(selector === undefined ? {} : {selector}),
      ...(mode === undefined ? {} : {mode}),
    });
    return {...result, nextSeq:seq};
  }
  createTab(p:{sessionId:string;seq:number;url?:string}){return this.call('createTab',p);}
  closeTab(p:{sessionId:string;pageId:string;seq:number}){return this.call('closeTab',p);}
  release(p:{sessionId:string;seq:number}){return this.call('release',p);}
  html(p:{sessionId:string;pageId:string;offset?:number;maxChars?:number;captureId?:string}){return this.call('html',p);}
  execute(p:{sessionId:string;pageId:string;seq:number;mode:'playwright'|'javascript';code:string;timeoutMs?:number}|{sessionId:string;pageId:string;seq:number;steps?:PortableStep[];continue?:true;inputs?:Record<string,string>;next?:string}){return this.call('execute',p);}
  fill(p:Omit<ElementParams,'timing'> & {value:string;input?:string;observe?:Observation}){return this.call('fill',p);}
  click(p:ElementParams & {observe?:Observation|'target'}){return this.call('click',p);}
  press(p:ElementParams & {observe?:Observation;key:NonNullable<PortableStep['key']>}){return this.call('press',p);}
  hover(p:ElementParams & {observe?:Observation}){return this.call('hover',p);}
  snapshot(p:{sessionId:string;pageId:string;view?:'text'|'layout'|'vision';scope?:string;scopeRef?:string;compact?:boolean;refs?:boolean;match?:string|string[];outline?:boolean;depth?:number;maxChars?:number}){return this.call('snapshot',p);}
  locate(p:{sessionId:string;pageId:string;text?:string;role?:string;name?:string;terms?:string[];exact?:boolean;details?:boolean;quick?:boolean;selector?:string;ref?:string;scope?:string;scopeRef?:string}){return this.call('locate',p);}
  navigate(p:{sessionId:string;pageId:string;seq:number;url:string}){return this.call('navigate',p);}
  capabilities(){return this.call('capabilities',{});}
  network(p:NetworkParams){return this.call('network',{...p});}
  diagnose(){return this.call('diagnose',{});}
  wait(p:WaitParams){return this.call('wait',{...p});}
  assert(p:WaitParams){return this.call('assert',{...p});}
  records(p:RecordsParams={}){return this.call('records',{...p});}
  trace(p:Record<string,unknown>={}){return this.call('trace',{...p});}
  preset(p:Record<string,unknown>){return this.call('preset',{...p});}
}
export async function loadConfig(path?: string): Promise<ClientConfig> {
  try {
    const file = path ?? process.env.BB_CLIENT_CONFIG ?? Settings.client(Settings.read());
    if (!file) throw new ClientError('missingConfigPath');
    const config = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
    BridgeClient.validate(config);
    return config;
  } catch (error) {
    if (error instanceof ClientError && error.code === 'missingConfigPath') throw error;
    throw new ClientError('invalidConfig');
  }
}

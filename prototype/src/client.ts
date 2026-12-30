import { open, readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { BusinessLimit, BusinessMethod } from './business.js';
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
  /** Read on the calling machine. Neither the Broker nor the page receives a local path. */
  async uploadFile(p: {sessionId:string; pageId:string; seq:number; selector:string; path:string; mimeType?:string}) {
    const {sessionId, pageId, selector, path} = p;
    const name = basename(path);
    if (!selector.trim() || name.length > BusinessLimit.Name || !Number.isSafeInteger(p.seq) || p.seq < 1)
      throw new ClientError('invalid_params');
    const images: Record<string,string> = { '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp' };
    const mimeType = p.mimeType ?? images[extname(name).toLowerCase()];
    const file = await open(path, 'r').catch(() => { throw new ClientError('file_read_failed'); });
    let seq = p.seq;
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > BusinessLimit.FileBytes) throw new ClientError('invalid_upload');
      const {uploadId, chunkBytes} = await this.call(BusinessMethod.UploadStart, {
        sessionId, pageId, seq: seq++, files: [{ name, mimeType, size: info.size }],
      });
      if (!uploadId || !Number.isSafeInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > BusinessLimit.ChunkBytes)
        throw new ClientError('invalid_response');
      const buffer = Buffer.alloc(chunkBytes);
      for (let offset = 0; offset < info.size;) {
        const {bytesRead} = await file.read(buffer, 0, Math.min(chunkBytes, info.size - offset), offset);
        if (!bytesRead) throw new ClientError('file_read_failed');
        const {nextOffset} = await this.call(BusinessMethod.UploadChunk, {
          sessionId, pageId, seq: seq++, uploadId, fileIndex: 0, offset, data: buffer.toString('base64', 0, bytesRead),
        });
        if (nextOffset !== offset + bytesRead) throw new ClientError('invalid_response');
        offset = nextOffset;
      }
      const result = await this.call(BusinessMethod.UploadFinish, { sessionId, pageId, seq: seq++, uploadId, selector });
      return { ...result, nextSeq: seq };
    } finally { await file.close(); }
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

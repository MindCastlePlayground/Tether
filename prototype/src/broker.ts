import { createServer as createSecureServer, Server as SecureServer } from 'node:https';
import { createServer as createPlainServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID, timingSafeEqual, X509Certificate } from 'node:crypto';
import { BlockList } from 'node:net';
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { Policy } from './policy.js';
import { WebSocketServer, WebSocket } from 'ws';
import { Config } from './config.js';
import { Engine } from './engine.js';
import { ExecuteSpec } from './execute.js';
import { Portable } from './portable.js';
import { SessionTasks } from './session-tasks.js';
import { Settings } from './settings.mjs';
import { TaskStore } from './task-store.js';
import { Support, Journal, Conditions } from './support.js';
import { Trace, Presets } from './preset.js';
import { BusinessApi } from './business-api.js';
import { BusinessMethod } from './business.js';
import { Method, Limit, Wire, Action, Effect, PolicyKey, Brand, BrokerControl as Control, Find, PUBLIC, WRITES, type RPC, type Params } from './protocol.js';

interface Pending {resolve:(v:any)=>void;reject:(e:Error)=>void;timer:NodeJS.Timeout;}
interface Ledger {high:number; records:Map<number,{body:string,result:Promise<any>,at:number}>; tail:Promise<any>;}
export class Broker {
  static { for(const method of BusinessApi.Names){PUBLIC.add(method);if(method!==BusinessApi.PopupCandidates)WRITES.add(method);} }
  private journal=new Journal();
  private trace=new Trace();
  private presets=new Presets();
  private recorders = new Map<string, SessionTasks>();
  private tasks(clientId: string): SessionTasks {
    const identity = Broker.identity(clientId);
    let tasks = this.recorders.get(identity);
    if (!tasks) {
      const root = this.file ? join(dirname(this.file), 'tasks', Config.hash(identity).slice(0, 24)) : undefined;
      tasks = new SessionTasks(new TaskStore(root));
      this.recorders.set(identity, tasks);
    }
    return tasks;
  }
  private host?:WebSocket; private clients=new Map<string,WebSocket>();
  // Only automatic grants can be used by a second connection with the same credential.
  private shared = new Map<string, string>();
  private pending=new Map<string,Pending>();private ledger=new Map<string,Ledger>();
  private engine=new Engine((m,p)=>this.forward(m,p),(p,url)=>this.policy.check(Broker.identity(p.clientId),Action.Observe,url)!==Effect.Deny);
  private servers:Server[]=[];private sockets=new Set<WebSocket>();
  private timer?:NodeJS.Timeout;
  private policy:Policy;
  constructor(private cfg:any,private file?:string){this.policy=new Policy(cfg.policyFile??join(file?dirname(file):process.cwd(),PolicyKey.File));}
  async start():Promise<void>{
    const plain = this.cfg.transport === Config.LocalTransport;
    if ((this.cfg.transport !== undefined && !plain) || (plain && this.cfg.lan)) throw Error('invalid_transport');
    const renew = !plain && !this.cfg.lan && this.cfg.autoCertificate === true;
    const binds=[{ip:'127.0.0.1',port:this.cfg.port,cidrs:['127.0.0.1/32']}];
    if(this.cfg.lan){if(!Config.privateIP(this.cfg.lan.ip)||this.cfg.lan.ip==='127.0.0.1'||!this.cfg.lan.cidrs?.length)throw Error('invalid_lan');binds.push(this.cfg.lan);}
    try { for(const bind of binds){
      const allow=new BlockList();for(const cidr of bind.cidrs){const [ip,bits]=cidr.split('/');if(!Config.privateIP(ip)||!/^\d+$/.test(bits)||+bits<8||+bits>32)throw Error('invalid_cidr');allow.addSubnet(ip,+bits,'ipv4');}
      const control = (req: IncomingMessage, res: ServerResponse) => this.control(req, res);
      const server = plain ? createPlainServer(control) : this.secureServer(control, renew);
      const wss=new WebSocketServer({noServer:true,maxPayload:Limit.Frame,perMessageDeflate:false});
      server.on('upgrade',(req,socket,head)=>{
        const ip=req.socket.remoteAddress??'';const auth=req.headers[Wire.Auth];
        const token=typeof auth==='string'&&auth.startsWith(Wire.Bearer)?auth.slice(Wire.Bearer.length):'';
        const hash=Config.hash(token);const identity=Object.entries(this.cfg.tokens as Record<string,string>).find(([,v])=>v.length===hash.length&&timingSafeEqual(Buffer.from(v),Buffer.from(hash)))?.[0];
        if(req.url!==Wire.Path||req.headers[Wire.Origin]!==undefined||!allow.check(ip,'ipv4')||!identity||(identity===Wire.Host&&ip!=='127.0.0.1')){socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return;}
        if(identity===Wire.Host&&this.host){socket.end('HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n');return;}
        if(identity!==Wire.Host&&this.clients.size>=Limit.Clients){socket.end(Wire.Busy);return;}
        // Each client connection is its own instance, so several agents can share one credential.
        const id=identity===Wire.Host?identity:this.instance(identity);
        wss.handleUpgrade(req,socket,head,ws=>this.connected(ws,id));
      });
      await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(bind.port,bind.ip,()=>resolve());});this.servers.push(server);
    } } catch (err) { await this.stop(); throw err; }
    this.timer=setInterval(()=>this.heartbeat(),Limit.Heartbeat);
  }
  private secureServer(control: (req: IncomingMessage, res: ServerResponse) => void, renew: boolean): SecureServer {
    let credentials = this.credentials();
    if (!renew) return createSecureServer(credentials, control);
    const expired = () => Date.now() >= expiry;
    let expiry = new X509Certificate(credentials.cert).validToDate.getTime();
    if (expired()) {
      credentials = this.renewCertificate();
      expiry = new X509Certificate(credentials.cert).validToDate.getTime();
    }
    const server = createSecureServer(credentials, control);
    // Run before Node wraps the socket in TLS so even IP clients without SNI get the new certificate.
    server.prependListener('connection', socket => {
      if (!expired()) return;
      try {
        const next = this.renewCertificate();
        server.setSecureContext(next);
        expiry = new X509Certificate(next.cert).validToDate.getTime();
      } catch {
        socket.destroy();
        process.stderr.write('broker_certificate_renewal_failed\n');
      }
    });
    return server;
  }
  private credentials() {
    return {key:readFileSync(this.cfg.keyFile), cert:readFileSync(this.cfg.certFile), minVersion:'TLSv1.2' as const};
  }
  private renewCertificate() {
    if (!this.file) throw Error('certificate_runtime_required');
    const root = dirname(dirname(this.file));
    const python = process.platform === 'win32' ? join(root,'.venv','Scripts','python.exe') : join(root,'.venv','bin','python');
    execFileSync(python, ['-B', join(root,'scripts','setup.py'), '--renew'], {windowsHide:true, timeout:15000});
    return this.credentials();
  }
  private heartbeat():void{
    const host=this.host;
    if(!host)return;
    for(const clientId of this.clients.keys())void this.forward(Method.Heartbeat,{clientId}).catch(error=>{
      if(error.message!=='queue_full'&&this.host===host)host.terminate();
    });
  }
  private control(req:IncomingMessage,res:ServerResponse):void {
    const auth=req.headers[Wire.Auth];
    const token=typeof auth==='string'&&auth.startsWith(Wire.Bearer)?auth.slice(Wire.Bearer.length):'';
    const hash=Config.hash(token);
    const id=Object.entries(this.cfg.tokens as Record<string,string>).find(([,v])=>v.length===hash.length&&timingSafeEqual(Buffer.from(v),Buffer.from(hash)))?.[0];
    if(req.socket.remoteAddress!=='127.0.0.1'||req.headers[Wire.Origin]!==undefined||!id){res.writeHead(403);res.end();return;}
    const health=req.method===Control.Get&&req.url===Control.Health;
    const stop=req.method===Control.Post&&req.url===Control.Stop&&id===Wire.Host;
    if(!health&&!stop){res.writeHead(404);res.end();return;}
    res.writeHead(200);res.end(JSON.stringify({name:Brand.Name,version:Brand.Version}));
    if(stop)setImmediate(()=>void this.stop());
  }
  private connected(ws:WebSocket,identity:string):void{
    this.sockets.add(ws);ws.on('error',()=>{});
    if(identity===Wire.Host)this.host=ws;else this.clients.set(identity,ws);
    ws.on('message',data=>{
      let msg:RPC;try{msg=JSON.parse(data.toString());}catch{ws.close(1008);return;}
      if(identity===Wire.Host){
        if(msg.method===Method.Event){this.engine.event(msg.params??{});return;}
        const pending=this.pending.get(String(msg.id));if(!pending)return;clearTimeout(pending.timer);this.pending.delete(String(msg.id));
        if(msg.error)pending.reject(Error(/^[a-z_]+$/.test(msg.error.message)?msg.error.message:'extension_error'));else pending.resolve(msg.result);return;
      }
      void this.handle(identity,msg).then(result=>{if(ws.readyState===WebSocket.OPEN)this.send(ws,{jsonrpc:Wire.Version,id:msg.id,result});},e=>{
        if(ws.readyState===WebSocket.OPEN)this.send(ws,{jsonrpc:Wire.Version,id:msg.id,error:{code:-32000,message:/^[a-z_]+$/.test(e.message)?e.message:'request_failed'}});
      });
    });
    ws.on('close',()=>{
      this.sockets.delete(ws);
      if(identity===Wire.Host){this.host=undefined;this.engine.drop();for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error('host_disconnected'));}this.pending.clear();for(const c of this.clients.values())c.close(1011);}
      else{
        this.clients.delete(identity);
        for (const [session, owner] of this.shared) if (owner === identity) this.shared.delete(session);
        this.tasks(identity).drop(identity);
        this.engine.drop(identity);
        void this.forward(Method.Lost,{clientId:identity}).catch(()=>{});
        for(const key of this.ledger.keys())if(key.startsWith(identity+'/'))this.ledger.delete(key);
      }
    });
  }
  private instance(identity:string):string{let id:string;do id=identity+Wire.Instance+randomUUID().slice(0,8);while(this.clients.has(id));return id;}
  static identity(clientId:string):string{
    const split = clientId.lastIndexOf(Wire.Instance);
    return split < 0 ? clientId : clientId.slice(0, split);
  }
  private send(ws:WebSocket,msg:RPC):void{
    let body=JSON.stringify(msg);
    if(Buffer.byteLength(body)>Limit.Frame){
      if(msg.method)throw Error(Limit.Payload);
      body=JSON.stringify({jsonrpc:Wire.Version,id:msg.id,error:{code:-32000,message:Limit.Payload}});
    }
    ws.send(body);
  }
  private forward(method:string,params:Params):Promise<any>{
    if(!this.host||this.host.readyState!==WebSocket.OPEN)return Promise.reject(Error('host_unavailable'));
    if(this.pending.size>=128)return Promise.reject(Error('queue_full'));
    const id=randomUUID();return new Promise((resolve,reject)=>{
      const image = method === Method.CDP && params.method === 'Page.captureScreenshot';
      const timer=setTimeout(()=>{
        this.pending.delete(id);
        reject(Error(image ? 'image_timeout' : 'outcome_unknown'));
      },image ? Limit.ImageWait : Limit.Wait);
      this.pending.set(id,{resolve,reject,timer});
      try{this.send(this.host!,{jsonrpc:Wire.Version,id,method,params});}
      catch(error){clearTimeout(timer);this.pending.delete(id);reject(error);}
    });
  }
  private async sessionClient(clientId: string, {method, params}: RPC): Promise<string> {
    if (!method || !params || typeof params.sessionId !== 'string') return clientId;
    const {sessionId, pageId} = params;
    if (!(WRITES.has(method) || Find.Reads.has(method) || method === Method.Tabs || method === Method.Network ||
        method === BusinessApi.PopupCandidates || method === Support.Wait || method === Support.Assert ||
        method === Support.Trace || method === Support.Preset)) return clientId;
    const owner = this.shared.get(sessionId);
    if (!owner || owner === clientId || Broker.identity(owner) !== Broker.identity(clientId)) return clientId;
    // A popup revocation must take effect even on retries served from the owner's write ledger.
    const tabs = await this.forward(Method.Tabs, { clientId: owner, sessionId });
    if (!this.clients.has(clientId) || !this.clients.has(owner) || this.shared.get(sessionId) !== owner)
      throw Error('client_disconnected');
    if (pageId && !(tabs.pages ?? tabs).some((page: Params) => page.pageId === pageId))
      throw Error('page_forbidden');
    return owner;
  }
  async handle(clientId:string,msg:RPC):Promise<any>{
    const start=Date.now();
    const who = Broker.identity(clientId);
    const params = msg.params ?? {};
    let log = msg.method === Method.Fill ? { ...params, value: undefined } : params;
    try {
      if(msg.jsonrpc!==Wire.Version||msg.id===undefined||!msg.method||!(PUBLIC.has(msg.method)||Support.Methods.includes(msg.method))||!msg.params||typeof msg.params!=='object'||Array.isArray(msg.params)||Object.hasOwn(msg.params,'clientId'))throw Error('invalid_request');
      const owner = await this.sessionClient(clientId, msg);
      if (msg.method === Method.Fill && !this.tasks(owner).tracked({ ...params, clientId: owner })) log = params;
      const result = await this.dispatch(owner, msg, clientId);
      this.journal.add(who, msg.method ?? 'invalid', start, result);
      this.trace.note(who, msg.method ?? '', log, result);
      if (result?.timing && params.timing === true && msg.method && Find.Interactions.has(msg.method))
        return { ...result, timing: { ...result.timing, brokerMs: Date.now() - start } };
      return result;
    } catch (e) {
      const message = (e as Error).message;
      this.journal.add(who, msg.method ?? 'invalid', start, undefined, message);
      this.trace.note(who, msg.method ?? '', log, undefined, message);
      throw e;
    }
  }
  private async dispatch(clientId:string,msg:RPC,caller:string):Promise<any>{
    if(!msg.method||!msg.params)throw Error('invalid_request');
    if(msg.method===Support.Records)return this.journal.read(Broker.identity(clientId),msg.params.op??'list');
    if (msg.method === Support.Trace && ['tasks', 'resume', 'discard'].includes(msg.params.op)) {
      const p = msg.params;
      const url = p.sessionId && p.pageId ? await this.pageUrl({ ...p, clientId }) : undefined;
      return this.tasks(clientId).resume(clientId, p, session => (this.ledger.get(clientId + '/' + session)?.high ?? 0) + 1, url);
    }
    if(msg.method===Support.Trace)return this.trace.read(Broker.identity(clientId),msg.params);
    if (msg.method === Support.Preset && msg.params.taskId !== undefined) {
      if (msg.params.id !== undefined || msg.params.steps !== undefined) throw Error('invalid_params');
      const value = this.tasks(clientId).preset(msg.params);
      if (msg.params.op !== 'run') return value;
      return this.dispatch(clientId, { ...msg, method: Method.Execute, params: value }, caller);
    }
    if(msg.method===Support.Preset)return this.presets.execute(Broker.identity(clientId),msg.params,(method,params)=>this.handle(caller,{jsonrpc:Wire.Version,id:msg.id,method,params}));
    if(msg.method===Support.Diagnose){
      let browser;let code;try{browser=await this.forward(Method.Capabilities,{clientId});}catch(e){code=(e as Error).message;}
      const versionMatch=browser?.version?browser.version===Brand.Version:null;
      const installedBuild = Config.extensionRelease(this.file).build ?? null;
      const extensionBuild = typeof browser?.build === 'string' && browser.build ? browser.build : null;
      const buildMatch = installedBuild && extensionBuild ? installedBuild === extensionBuild : null;
      const hint = versionMatch === false ? 'Update the runtime and reload the matching extension.'
        : buildMatch === false ? 'The loaded extension has a different build. Finish active sessions so it can reload.'
        : browser ? 'ready' : 'Load the matching extension and inspect Native Messaging status in its popup.';
      return { version: Brand.Version, extensionVersion: browser?.version ?? null, versionMatch, installedBuild, extensionBuild,
        buildMatch, broker:'connected', nativeHost:this.host?'connected':'disconnected', browser:browser?'responsive':'unavailable',
        code, policy:this.policy.summary(), hint };
    }
    if(msg.method===Support.Wait||msg.method===Support.Assert) {
      let url: string | undefined;
      const result = await Conditions.run({...msg.params,clientId}, async (method,p) => {
        const {clientId: _, ...params} = p;
        const read = await this.dispatch(clientId,{jsonrpc:Wire.Version,id:msg.id,method,params},caller);
        url = read.url;
        return read;
      });
      return this.tasks(clientId).condition({ ...msg.params, clientId }, result, url);
    }
    if(msg.method===Method.Capabilities)return {prototype:'M0',version:Brand.Version,browserConnected:!!this.host,engine:'playwright-core-1.64.0',snapshotViews:['text','layout','vision'],available:[...PUBLIC,...Support.Methods],locators:['ref','selector','role','text','xpath-text-rewrite','actionable-ancestor'],unsupported:['rawCDP'],policy:this.policy.summary()};
    if(BusinessApi.Names.includes(msg.method))BusinessApi.valid(msg.method,msg.params);
    if (msg.method === Method.ReloadExtension && (Object.keys(msg.params).length !== 1 ||
        typeof msg.params.extensionId !== 'string' || !Limit.ExtensionId.test(msg.params.extensionId)))
      throw Error('invalid_params');
    const params:Params={...msg.params,clientId};
    if (msg.method === Method.Request) SessionTasks.notes(params);
    const batch = msg.method === Method.Execute && (params.steps !== undefined || params.continue !== undefined);
    if (batch) {
      const parsed = Portable.Batch.safeParse(msg.params);
      if (!parsed.success) throw Error('invalid_params');
      Object.assign(params, parsed.data);
    } else if (msg.method === Method.Execute) ExecuteSpec.validate(params);
    const who=Broker.identity(clientId);this.policy.check(who,null,null);
    const action=batch?null:msg.method===Method.Request?Action.Session:Find.Engine.has(msg.method)?Find.permission(msg.method):msg.method===Method.Network?Action.Observe:Object.values(Action).find(a=>a===msg.method)??null;
    let origin:string|null=null;let pages:Params[]|undefined;
    if(action===Action.Navigate||action===Action.Create||(action===Action.Session&&params.mode===PolicyKey.New))origin=params.url??null;
    else if([Action.Observe,Action.Fill,Action.Click,Action.Close,Action.Execute].includes(action as Action)||(action===Action.Session&&params.mode===PolicyKey.Attach)){
      try{
        const tabs=await this.forward(action===Action.Session?Method.Available:Method.Tabs,{clientId,sessionId:params.sessionId});
        pages=Array.isArray(tabs)?tabs:(tabs?.pages??tabs?.tabs??[]);
        origin=pages?.find(v=>action===Action.Session?v.tabId===params.tabId:v.pageId===params.pageId)?.url??null;
      }catch{}
    }
    // Condition probes own their polling budget. A direct read waits only
    // for a navigation already in progress. Never attach to the blank page.
    if(origin==='about:blank' && Object.hasOwn(params,Find.Probe))return {pending:true};
    if(origin==='about:blank' && Find.Reads.has(msg.method) && params.pageId){
      const page=pages?.find(v=>v.pageId===params.pageId);
      if(!page?.pendingNavigation)throw Error('page_not_ready');
      await this.pageUrl(params,true);
      // Resolve authority again after the navigation. A pending URL never grants access.
      const tabs=await this.forward(Method.Tabs,{clientId,sessionId:params.sessionId});
      pages=Array.isArray(tabs)?tabs:(tabs?.pages??tabs?.tabs??[]);
      const current=pages?.find(v=>v.pageId===params.pageId);
      if(!current || !/^https?:\/\//i.test(current.url??''))throw Error('page_not_ready');
      origin=current.url;
    }
    const effect=this.policy.check(who,action,origin);
    if(effect===Effect.Deny)throw Error(PolicyKey.Denied);
    delete params[PolicyKey.Ask];if(effect===Effect.Ask)params[PolicyKey.Ask]=true;
    if(!WRITES.has(msg.method))return this.run(msg.method,params,pages);
    // Writes re-read pages inside the queue so earlier writes in the session are reflected.
    if(typeof params.sessionId!=='string'||!Number.isSafeInteger(params.seq)||params.seq<=0)throw Error('invalid_seq');
    // Refuse before recording the seq, so host_unavailable always means "not executed" and is safe to retry.
    if(!this.host||this.host.readyState!==WebSocket.OPEN)throw Error('host_unavailable');
    const key=`${clientId}/${params.sessionId}`;let l=this.ledger.get(key);
    if(!l){l={high:0,records:new Map(),tail:Promise.resolve()};this.ledger.set(key,l);}
    const body=Config.hash(JSON.stringify([msg.method,Object.entries(msg.params).sort(([a],[b])=>a.localeCompare(b))]));
    const old=l.records.get(params.seq);
    if(old){if(Date.now()-old.at>300000)throw Error('request_expired');if(old.body!==body)throw Error('request_conflict');return old.result;}
    if(params.seq<=l.high)throw Error('request_expired');
    if(l.records.size>=Limit.Records)throw Error('queue_full');
    // Dialog handling must unblock an in-flight click instead of waiting behind it.
    const dialog=msg.method===BusinessMethod.Dialog;
    // A dialog may arrive while the earlier click is still checking page policy.
    // Reserve its sequence without expiring that earlier request.
    if(!dialog)l.high=params.seq;
    const result=(dialog?Promise.resolve():l.tail.catch(()=>{})).then(()=>{
      if (!this.clients.has(clientId) || !this.clients.has(caller)) throw Error('client_disconnected');
      return this.run(msg.method!,params);
    });
    l.tail=dialog?Promise.allSettled([l.tail,result]).then(()=>{}):result;l.records.set(params.seq,{body,result,at:Date.now()});return result;
  }
  private async pageUrl(p: Params, pendingNavigationOnly = false): Promise<string> {
    const end = Date.now() + 3000;
    for (;;) {
      const tabs = await this.forward(Method.Tabs, { clientId: p.clientId, sessionId: p.sessionId });
      const page = (Array.isArray(tabs) ? tabs : tabs.pages ?? []).find((v: Params) => v.pageId === p.pageId);
      if (!page) throw Error('page_forbidden');
      if (page.url && page.url !== 'about:blank' && (!pendingNavigationOnly || /^https?:\/\//i.test(page.url))) return page.url;
      if (pendingNavigationOnly && !page.pendingNavigation) throw Error('page_not_ready');
      if (Date.now() >= end) throw Error('page_not_ready');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }

  private async batch(p: Params): Promise<Params> {
    const current = await this.pageUrl(p);
    const origin = new URL(current).origin;
    if (!/^https?:\/\//.test(origin) || (p.origin && p.origin !== origin)) throw Error('task_origin_changed');
    return this.tasks(p.clientId).execute(p, origin, async (step, value) => {
      const check = (url: string) => {
        if (!this.clients.has(p.clientId)) throw Error('client_disconnected');
        if (!/^https?:\/\//i.test(url) || new URL(url).origin !== origin) throw Error('task_origin_changed');
        if (this.policy.check(Broker.identity(p.clientId), Action.Execute, url, true) === Effect.Deny ||
            this.policy.check(Broker.identity(p.clientId), Portable.action(step), url) !== Effect.Allow ||
            (step.op === 'press' && this.policy.check(Broker.identity(p.clientId), Action.Fill, url) !== Effect.Allow))
          throw Error(PolicyKey.Denied);
      };
      check(await this.pageUrl(p));
      return this.engine.step({ ...p, origin, step, value }, check);
    });
  }

  private async run(method:string,p:Params,known?:Params[]):Promise<any>{
    if (method === Method.Execute && (p.steps || p.continue)) return this.batch(p);
    if(method===Method.Execute){
      const check=(url:string,actions:Action[]=[]):void=>{
        if(!this.clients.has(p.clientId))throw Error('client_disconnected');
        const identity=Broker.identity(p.clientId);
        if(!/^https?:\/\//.test(url)||[Action.Execute,...actions].some(action=>this.policy.check(identity,action,url)!==Effect.Allow))
          throw Error(PolicyKey.Denied);
      };
      const tabs=await this.forward(Method.Tabs,{clientId:p.clientId,sessionId:p.sessionId});
      const pages:Params[]=Array.isArray(tabs)?tabs:(tabs.pages??tabs.tabs??[]);
      const page=pages.find(tab=>tab.pageId===p.pageId);
      if(!page)throw Error('page_forbidden');
      check(page.url??'');
      const tasks = this.tasks(p.clientId);
      tasks.begin(p, method, page.url);
      const result = await this.engine.script(p,check);
      return tasks.finish(p, result.error ? result : { ...result, sideEffect: 'applied' }, result);
    }
    if(method===BusinessApi.PopupCandidates||method===BusinessApi.AdoptPopup){
      const candidates=await this.forward(BusinessApi.PopupCandidates,{clientId:p.clientId,sessionId:p.sessionId});
      const tabs=(candidates.tabs??[]).filter((tab:Params)=>this.policy.check(Broker.identity(p.clientId),Action.Create,tab.url??null)!==Effect.Deny);
      if(method===BusinessApi.PopupCandidates)return {tabs};
      if(!tabs.some((tab:Params)=>tab.tabId===p.tabId&&tab.openerPageId===p.openerPageId))throw Error(PolicyKey.Denied);
      return this.tasks(p.clientId).newPage(p, await this.forward(method,p));
    }
    if(BusinessApi.Names.includes(method)){
      const tabs=await this.forward(Method.Tabs,{clientId:p.clientId,sessionId:p.sessionId});
      const page=(tabs.pages??tabs).find((v:Params)=>v.pageId===p.pageId);
      if(!page)throw Error('page_forbidden');
      const action=method.startsWith('upload')?Action.Fill:method===BusinessMethod.Dialog?Action.Click:Action.Observe;
      if(this.policy.check(Broker.identity(p.clientId),action,page.url??null)===Effect.Deny)throw Error(PolicyKey.Denied);
      if (method === BusinessMethod.UploadStart || method === BusinessMethod.UploadFinish) {
        if (!/^https?:\/\//i.test(page.url)) throw Error('page_forbidden');
        p.origin = new URL(page.url).origin;
      }
      return this.engine.run(method,p);
    }
    if(method===Method.Network){
      const tabs=await this.forward(Method.Tabs,{clientId:p.clientId,sessionId:p.sessionId});
      const pages:Params[]=Array.isArray(tabs)?tabs:(tabs.pages??tabs.tabs??[]);
      const page=pages.find(v=>v.pageId===p.pageId);if(!page)throw Error('page_forbidden');
      if(this.policy.check(Broker.identity(p.clientId),Action.Observe,page.url??null)===Effect.Deny)throw Error(PolicyKey.Denied);
      const result=await this.forward(method,p);
      // Navigation or policy changes during a body read must not bypass observe rules.
      const current=await this.forward(Method.Tabs,{clientId:p.clientId,sessionId:p.sessionId});
      const now:Params[] = Array.isArray(current)?current:(current.pages??current.tabs??[]);
      const active=now.find(v=>v.pageId===p.pageId);if(!active)throw Error('page_forbidden');
      if(this.policy.check(Broker.identity(p.clientId),Action.Observe,active.url??null)===Effect.Deny)throw Error(PolicyKey.Denied);
      return result;
    }
    if(Find.Engine.has(method)){
      // Ask authority on every request, even when reusing an engine. Queued writes re-check policy on fresh state.
      let pages:Params[]=known??[];
      if(!known||WRITES.has(method)){const tabs=await this.forward(Method.Tabs,{clientId:p.clientId,sessionId:p.sessionId});pages=Array.isArray(tabs)?tabs:(tabs.pages??tabs.tabs??[]);}
      const page=pages.find((v:Params)=>v.pageId===p.pageId);if(!page)throw Error('page_forbidden');
      const identity = Broker.identity(p.clientId);
      if (this.policy.check(identity, Find.permission(method), page.url ?? null) !== Effect.Allow ||
          (method === Method.Press && this.policy.check(identity, Action.Fill, page.url ?? null) !== Effect.Allow))
        throw Error(PolicyKey.Denied);
      Broker.validate(method,p);
      const viewport = method === Method.Snapshot && (p.view === 'layout' || p.view === 'vision');
      if(method===Method.Html || viewport){
        if (viewport) p.origin = new URL(page.url).origin;
        const result=await this.engine.run(method,p);
        const current=await this.forward(Method.Tabs,{clientId:p.clientId,sessionId:p.sessionId});
        const active=(Array.isArray(current)?current:current.pages??[]).find((v:Params)=>v.pageId===p.pageId);
        if(!active || (viewport && (active.url !== page.url || new URL(active.url).origin !== p.origin))) throw Error('page_forbidden');
        if(this.policy.check(identity,Action.Observe,active.url??null)!==Effect.Allow)throw Error(PolicyKey.Denied);
        return result;
      }
      let recording = false;
      const tasks = this.tasks(p.clientId);
      let result: Params;
      try {
        result = await this.engine.run(method, p, (target, url) => {
          tasks.begin(p, method, url, target);
          recording = true;
        });
      } catch (error) {
        const code = (error as Error).message;
        if (code?.startsWith('task_') || code === Limit.Payload) throw error;
        if (!WRITES.has(method)) throw Error('engine_failed');
        result = {sideEffect:'possible',error:'outcome_unknown'};
      }
      if (!recording) return result;
      const start = result.timing ? performance.now() : 0;
      const completed = tasks.finish(p, result);
      if (result.timing) result.timing.stages.commit = { ms: Math.round((performance.now() - start) * 10) / 10, commands: 0 };
      return completed;
    }
    const tasks = this.tasks(p.clientId);
    if (method === Method.Request || method === Method.Status) {
      const { goal, rules, next, ...params } = p;
      const grant = await this.forward(method, params);
      if (method === Method.Request && grant.status === 'approved' && grant.automatic === true &&
          typeof grant.sessionId === 'string' && this.clients.has(p.clientId))
        this.shared.set(grant.sessionId, p.clientId);
      return tasks.grant(p.clientId, p, grant);
    }
    if (method === Method.Navigate) tasks.begin(p, method, p.url);
    const result=await this.forward(method,p);
    if (method === Method.Tabs && this.shared.get(p.sessionId) === p.clientId) {
      const ledger = this.ledger.get(p.clientId + '/' + p.sessionId);
      return { ...result, nextSeq: ledger ? Math.max(...ledger.records.keys()) + 1 : 1 };
    }
    if (method === Method.Create) return tasks.newPage(p, result);
    if (method === Method.Navigate) return tasks.finish(p, result);
    if (method === Method.Release || method === Method.Close)
      tasks.drop(p.clientId, p.sessionId, method === Method.Close ? p.pageId : undefined);
    if (method === Method.Release) {
      if (this.shared.get(p.sessionId) === p.clientId) this.shared.delete(p.sessionId);
      this.engine.drop(p.clientId,p.sessionId);
    }
    return result;
  }
  static validate(method:string,p:Params):void{
    if(method===Method.Html){
      if(typeof p.sessionId!=='string'||!p.sessionId||typeof p.pageId!=='string'||!p.pageId||
        p.offset!==undefined&&(!Number.isSafeInteger(p.offset)||p.offset<0)||
        p.maxChars!==undefined&&(!Number.isSafeInteger(p.maxChars)||p.maxChars<1||p.maxChars>30000)||
        p.captureId!==undefined&&(typeof p.captureId!=='string'||!p.captureId||p.captureId.length>100)||
        (p.offset??0)>0&&!p.captureId)throw Error('invalid_params');
      return;
    }
    const text=(v:unknown,max=2000)=>v===undefined||(typeof v==='string'&&v.length>0&&v.length<=max);
    const ref=p.ref===undefined||(typeof p.ref==='string'&&Find.Ref.test(p.ref));
    const scoped=(scope:unknown,scopeRef:unknown)=>text(scope)&& (scopeRef===undefined||typeof scopeRef==='string'&&Find.Ref.test(scopeRef))&&!(scope!==undefined&&scopeRef!==undefined);
    const terms=(v:unknown)=>Array.isArray(v)&&v.length>=1&&v.length<=8&&v.every(t=>typeof t==='string'&&t.trim().length&&t.length<=100);
    const view=(v:Params)=>(text(v.match,100)||terms(v.match))&&[v.compact,v.refs].every(x=>x===undefined||typeof x==='boolean');
    const observe=(v:unknown)=>v===undefined||v===false||(method===Method.Click&&v==='target')||!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>['scope','scopeRef','maxChars','compact','refs','match'].includes(k))&&view(v as Params)&&scoped((v as Params).scope,(v as Params).scopeRef)&&((v as Params).maxChars===undefined||Number.isSafeInteger((v as Params).maxChars)&&(v as Params).maxChars as number>0);
    let ok=text(p.selector)&&ref;
    if(Find.Interactions.has(method)&&p.timing!==undefined)ok&&=typeof p.timing==='boolean';
    if(method===Method.Press)ok&&=Portable.PressKey.safeParse(p.key).success;
    if(Find.Interactions.has(method))ok&&=(p.input===undefined||method===Method.Fill&&Portable.Key.safeParse(p.input).success)&&(p.next===undefined||TaskStore.Note.safeParse(p.next).success)&&(p.selector===undefined)!==(p.ref===undefined)&&observe(p.observe)&&(method!==Method.Fill||(typeof p.value==='string'&&p.value.length<=16000));
    if(method===Method.Locate)ok&&=text(p.text)&&text(p.role,64)&&text(p.name)&&[p.exact,p.details,p.quick].every(v=>v===undefined||typeof v==='boolean')&&scoped(p.scope,p.scopeRef)&&
      (p.terms===undefined ? [p.selector,p.ref,p.role,p.text,p.name].some(v=>v!==undefined) && !(p.name!==undefined && !p.role && !p.name.trim()) :
       terms(p.terms) && !p.exact && [p.selector,p.ref,p.role,p.text,p.name].every(v=>v===undefined));
    if (method === Method.Snapshot && p.view !== undefined && p.view !== 'text') {
      if (!['layout','vision'].includes(p.view) || Object.keys(p).some(k => !['sessionId','pageId','clientId','view'].includes(k) && !(p.view==='layout' && (k==='match'||k==='maxChars')))) throw Error('invalid_params');
    }
    if(method===Method.Snapshot)ok&&=scoped(p.scope,p.scopeRef)&&(p.outline===undefined||typeof p.outline==='boolean')&&[p.depth,p.maxChars].every(v=>v===undefined||Number.isSafeInteger(v)&&v>0)&&view(p);
    if(!ok)throw Error('invalid_params');
  }
  async stop():Promise<void>{if(this.timer)clearInterval(this.timer);this.engine.drop();for(const ws of this.sockets)ws.terminate();await Promise.all(this.servers.map(s=>new Promise<void>(r=>s.close(()=>r()))));}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const runtime = process.argv[2] ? undefined : Settings.read().runtime;
  const file = process.argv[2] ?? (runtime && join(runtime, '.local', 'broker.json'));
  if (!file) throw Error('missingConfigPath');
  const app=new Broker(Config.load(file),file);app.start().then(()=>process.stderr.write('broker_ready\n')).catch(()=>{process.stderr.write('broker_start_failed\n');process.exitCode=1;});
  process.on('SIGINT',()=>void app.stop());process.on('SIGTERM',()=>void app.stop());
}

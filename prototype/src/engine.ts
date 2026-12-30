import { chromium, type Browser, type Locator, type Page, type ConnectOverCDPTransport } from 'playwright-core';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Find, Limit, Method, type Action, type Params, type Forward } from './protocol.js';
import { Viewport } from './viewport.js';
import { Finder, Snapshot } from './locator.js';
import { Business, BusinessMethod } from './business.js';
import { Html } from './html.js';
import { Execute } from './execute.js';
import { pointerCheck } from './pointer.js';
import { Portable } from './portable.js';
import { Feedback } from './feedback.js';
import { Refs } from './refs.js';

interface Call { payload: boolean; pointer?: boolean; origin?: string; timing?: ActionTiming; feedback?: boolean }

/** Non-overlapping wall times. Count browser commands, never retain their arguments. */
class ActionTiming {
  private last = performance.now();
  commands = 0;
  private inputStart?: number;
  readonly pointer: Record<string, number> = {};
  stateCheck() {
    const start = performance.now();
    return () => {
      this.pointer.stateChecks = (this.pointer.stateChecks ?? 0) + 1;
      this.pointer.stateMs = Math.round(((this.pointer.stateMs ?? 0) + performance.now() - start) * 10) / 10;
    };
  }
  sent(method: string) {
    this.commands++;
    if (this.inputStart === undefined) return;
    const key = method === 'DOM.scrollIntoViewIfNeeded' ? 'scroll'
      : method === 'DOM.getContentQuads' ? 'quads'
      : method === 'Input.dispatchMouseEvent' ? 'mouse' : undefined;
    if (!key) return;
    const start = this.inputStart;
    this.pointer[key] ??= Math.round(performance.now() - start);
    // These requests can overlap. Use offsets, never sum round trips.
    return () => { this.pointer[key + 'End'] = Math.round(performance.now() - start); };
  }
  readonly stages: Record<string, {ms:number; commands:number}> = {};
  mark = (name: string) => {
    const now = performance.now();
    this.stages[name] = { ms: Math.round((now - this.last) * 10) / 10, commands: this.commands };
    if (name === 'prepare') this.inputStart = now;
    if (name === 'input') this.inputStart = undefined;
    this.last = now;
    this.commands = 0;
  };
}

class CDP {
  static readonly Version='Browser.getVersion'; static readonly Auto='Target.setAutoAttach';
  static readonly Info='Target.getTargetInfo'; static readonly Targets='Target.getTargets';
  static readonly Attached='Target.attachedToTarget'; static readonly Detached='Target.detachedFromTarget';
  static readonly Focus='Emulation.setFocusEmulationEnabled';
}
/** One authorized page per in-process engine: no global browser target discovery. */
export class TabTransport implements ConnectOverCDPTransport {
  onmessage?: (message:object)=>void; onclose?: (reason?:string)=>void;
  readonly methods=new Set<string>();
  private closed=false; private attached=false;
  private childSessions=new Set<string>();
  readonly root='bb-page';
  constructor(private sendRPC:Forward, readonly grant:Params, private info:Params,private version:Params,private calls?:AsyncLocalStorage<Call>){}
  send(message:object):void { const call=this.calls?.getStore();queueMicrotask(()=>{void this.dispatch(message as Params,call);}); }
  private async dispatch(m:Params,call?:Call):Promise<void>{
    if(this.closed) return;
    this.methods.add(m.method);
    try {
      if (call?.feedback === false) throw Error('feedback_timeout');
      let result:unknown;
      if(!m.sessionId){
        switch(m.method){
          case CDP.Version: result=this.version;break;
          case CDP.Auto:
            if(!this.attached){this.attached=true;this.onmessage?.({method:CDP.Attached,params:{sessionId:this.root,targetInfo:{...this.info,attached:true},waitingForDebugger:false}});}
            result={};break;
          case CDP.Info: result={targetInfo:this.info};break;
          case CDP.Targets: result={targetInfos:[this.info]};break;
          default:throw Error('cdp_forbidden');
        }
      }else{
        const received = call?.timing?.sent(m.method);
        const check = call?.pointer ? pointerCheck(m.method, m.params) : undefined;
        const finish = check ? call?.timing?.stateCheck() : undefined;
        const request={...this.grant,method:m.method,params:check??m.params??{},...(call?.origin?{expectedOrigin:call.origin}:{})};
        if(m.sessionId!==this.root){if(!this.childSessions.has(m.sessionId))throw Error('unsupported_frame');result=await this.sendRPC(Method.CDP,{...request,childSessionId:m.sessionId});}
        else result=await this.sendRPC(Method.CDP,request);
        received?.();
        finish?.();
      }
      if(!this.closed)this.onmessage?.({id:m.id,sessionId:m.sessionId,result});
    }catch(error){
      const payload=error instanceof Error&&error.message===Limit.Payload;
      if(payload&&call)call.payload=true;
      if(call?.feedback!==false&&/^[A-Za-z]+\.[A-Za-z]+$/.test(m.method))process.stderr.write(`cdp_failed:${m.method}\n`);
      if(!this.closed)this.onmessage?.({id:m.id,sessionId:m.sessionId,error:{code:-32000,message:payload?Limit.Payload:'cdp_forbidden_or_failed'}});
    }
  }
  event(p:Params):void{
    if(this.closed)return;
    const sessionId=typeof p.childSessionId==='string'?p.childSessionId:this.root;
    if(p.method==='Target.attachedToTarget'&&p.params?.targetInfo?.type==='iframe'&&typeof p.params?.sessionId==='string')this.childSessions.add(p.params.sessionId);
    if(p.method==='Target.detachedFromTarget'&&typeof p.params?.sessionId==='string')this.childSessions.delete(p.params.sessionId);
    this.onmessage?.({sessionId,method:p.method,params:p.params});
  }
  close():void {if(!this.closed){this.closed=true;this.onclose?.();}}
}

export class Engine {
  private calls=new AsyncLocalStorage<Call>();
  private engines=new Map<string,{transport:TabTransport,browser:Browser,page:Page}>();
  private transports=new Map<string,TabTransport>();
  private connects=new Map<string,Promise<Page>>();
  private business=new Map<string,Business>();
  constructor(private forward:Forward,private observeAllowed:(p:Params,url:string)=>boolean=()=>true){}
  private redact(target:Params):void{
    // Text-derived metadata can contain a truncated or escaped previous value.
    // Fill returns identity and structural metadata; refs remain actionable.
    for(const key of ['text','name','selector','context','actionable','portable'])delete target[key];
    target.selectorUnique=false;
  }
  async script(p: Params, check: (url: string, actions?: Action[]) => void): Promise<Params> {
    const page=await this.page(p);
    const call={payload:false,origin:new URL(page.url()).origin};
    return this.calls.run(call,()=>Execute.run(page,this.forward,p,check));
  }
  async step(p: Params, check: (url: string) => void): Promise<Params> {
    const page = await this.page(p);
    check(page.url());
    return this.calls.run({ payload: false, origin: p.origin }, async () => {
      const result = await Portable.perform(page, p.step, p.value);
      if (result.sideEffect === 'none') check(page.url());
      return result;
    });
  }
  private key(p:Params):string{return `${p.clientId}/${p.sessionId}/${p.pageId}`;}
  async page(p:Params):Promise<Page>{
    const key=this.key(p);const existing=this.engines.get(key);if(existing)return existing.page;
    const pending=this.connects.get(key);if(pending)return pending;
    const promise=this.connect(p);this.connects.set(key,promise);
    try{return await promise;}finally{this.connects.delete(key);}
  }
  private async connect(p:Params):Promise<Page>{
    const key=this.key(p);
    const grant={clientId:p.clientId,sessionId:p.sessionId,pageId:p.pageId};
    const attached=await this.forward(Method.Attach,grant);
    if(!attached.targetInfo?.targetId||!attached.version?.product)throw Error('invalid_browser_info');
    const transport=new TabTransport(this.forward,grant,attached.targetInfo,attached.version,this.calls);
    this.transports.set(key,transport);
    try{
      await this.forward(Method.CDP,{...grant,method:CDP.Focus,params:{enabled:true}});
      const browser=await chromium.connectOverCDP(transport,{noDefaults:true,timeout:15000});
      const page=browser.contexts()[0]?.pages()[0];if(!page)throw Error('engine_page_missing');
      page.setDefaultTimeout(8000);this.engines.set(key,{transport,browser,page});this.business.set(key,new Business(page,key));return page;
    }catch{this.transports.delete(key);transport.close();await this.forward(Method.Detach,grant).catch(()=>{});throw Error('engine_connect_failed');}
  }
  async run(method:string,p:Params,before?: (target: Params | undefined, url: string) => void):Promise<Params>{
    const call:Call={payload:false,pointer:method===Method.Click||method===Method.Hover};
    if(p.timing===true && Find.Interactions.has(method))call.timing=new ActionTiming();
    return this.calls.run(call,async()=>{
      try{
        const result=await this.execute(method,p,before);
        if(call.timing)result.timing={stages:call.timing.stages,pointer:call.timing.pointer};
        return result;
      }
      catch(error){
        const message=error instanceof Error?error.message:'';
        if(call.payload||message.includes(Limit.Payload))throw Error(Limit.Payload);
        throw error;
      }
    });
  }
  private async feedback(loc: Locator, url: string, origin: string, changedUrl?: () => string | undefined) {
    const call = { payload: false, origin, timing: this.calls.getStore()?.timing, feedback: true };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.calls.run(call, async () => {
          const sample = await Feedback.read(loc, url, origin);
          // A pushState event can reach Playwright during the first read.
          // Retry only an address mismatch, within the original time budget.
          if (sample !== null || call.feedback === false) return sample;
          const next = changedUrl?.();
          if (next && next !== url) return Feedback.read(loc, next, origin);
        }),
        new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), Feedback.timeoutMs); }),
      ]);
    } catch { return undefined; }
    finally {
      call.feedback = false;
      if (timer) clearTimeout(timer);
    }
  }
  private async execute(method:string,p:Params,before?: (target: Params | undefined, url: string) => void):Promise<Params>{
    const page=await this.page(p);
    if([BusinessMethod.UploadStart,BusinessMethod.UploadChunk,BusinessMethod.UploadFinish,BusinessMethod.UploadDrop,BusinessMethod.DownloadStart,BusinessMethod.DownloadRead,BusinessMethod.DownloadDrop,BusinessMethod.Dialog].includes(method as any)){
      if (method === BusinessMethod.UploadFinish) this.calls.getStore()!.origin = p.origin;
      let service=this.business.get(this.key(p));if(!service){service=new Business(page,this.key(p));this.business.set(this.key(p),service);}
      return service.run(method,p);
    }
    if(method===Method.Html)return {...await Html.read(page,p),sideEffect:'none',engine:'playwright-core'};
    if (method === Method.Snapshot && (p.view === 'layout' || p.view === 'vision')) {
      const call = this.calls.getStore()!;
      call.origin = p.origin;
      if (new URL(page.url()).origin !== p.origin) throw Error('page_forbidden');
      return Viewport.read(page, p, this.forward);
    }
    if(method===Method.Snapshot)return {...await Finder.snapshot(page,p),engine:'playwright-core'};
    if(method===Method.Locate)return {...await Finder.locate(page,p),engine:'playwright-core'};
    if(!Find.Interactions.has(method))throw Error('unsupported_method');
    // Resolve to exactly one element first: a refusal here guarantees nothing was executed.
    const mark=this.calls.getStore()?.timing?.mark;
    mark?.('page');
    const r=await Finder.resolve(page,p,method);
    mark?.('resolve');
    if('fail' in r)return {...r.fail,engine:'playwright-core'};
    const url=page.url();
    const target=await Finder.target(page,r.loc,mark);
    mark?.('context');
    if (method === Method.Click && target.coveredBy?.blocking) {
      // Allow a transient blocker to disappear. Only refuse a confirmed
      // obstruction before recording a write or sending any input.
      await new Promise(resolve => setTimeout(resolve, 120));
      const stillBlocked = await Refs.read(r.loc, ({elements:[el],injected}, key) => {
        const b = el.getBoundingClientRect();
        return injected._engines.get(key)?.cover(el, {
          left: Math.max(0,b.left), top: Math.max(0,b.top),
          right: Math.min(innerWidth,b.right), bottom: Math.min(innerHeight,b.bottom)
        }, false);
      }, Find.RefEngine);
      mark?.('obstruction');
      if (stillBlocked?.blocking) return {
        sideEffect:'none', error:'target_obscured', coveredBy:stillBlocked, engine:'playwright-core',
        hint:'A dialog, frame or full-screen overlay blocks the target. Inspect the page before acting. Do not click through human verification.',
      };
      delete target.centerCovered;
      delete target.coveredBy;
    }
    before?.(target.portable, url);
    mark?.('record');
    const origin = method === Method.Click && p.observe !== false ? Feedback.origin(url) : undefined;
    const key = this.key(p);
    const engine = this.engines.get(key);
    const canReadFeedback = () => {
      try {
        const current = page.url();
        return !page.isClosed() && Feedback.origin(current) === origin && this.engines.get(key) === engine && this.observeAllowed(p, current);
      } catch { return false; }
    };
    const beforeState = origin && canReadFeedback() ? await this.feedback(r.loc, url, origin) : undefined;
    if (origin) mark?.('feedbackBefore');
    const observeTree = p.observe && p.observe !== 'target';
    const doc=observeTree ? await page.evaluateHandle(()=>document) : undefined;
    if(method===Method.Fill||method===Method.Press)this.redact(target);
    const result:Params={sideEffect:'applied',target,strategy:r.how,...(r.hint?{hint:r.hint}:{}),engine:'playwright-core'};
    // Finder has pinned the exact node. Playwright can act on that ref in
    // its selector world without transferring a handle through the page.
    mark?.('prepare');
    try {
      if (method === Method.Fill) await r.loc.fill(p.value);
      else if (method === Method.Press) await r.loc.press(p.key);
      else if (method === Method.Hover) await r.loc.hover();
      else await r.loc.click({noWaitAfter:true});
    }
    catch{result.sideEffect='possible';result.error='outcome_unknown';}
    finally{mark?.('input');}
    if (origin && beforeState && result.sideEffect === 'applied' && canReadFeedback()) {
      // pushState can change the address of the same live control. The
      // document-owned ref and the origin check exclude replacement pages.
      const afterState = await this.feedback(r.loc, page.url(), origin,
        () => canReadFeedback() ? page.url() : undefined);
      if (afterState) {
        const feedback = Feedback.describe(beforeState, afterState);
        if (feedback) result.feedback = feedback;
      }
      mark?.('feedback');
    }
    if(observeTree){
      let timer:ReturnType<typeof setTimeout>|undefined;
      try{
        const observe=async()=>{
          if(!this.observeAllowed(p,page.url()))throw Error('observation_denied');
          const snapshot=await Finder.snapshot(page,{...p.observe,maxChars:p.observe.maxChars??Find.ObserveChars});
          if(snapshot.error)throw Error(snapshot.error);
          const documentChanged=!(await doc!.evaluate(d=>d===document).catch(()=>false));
          const navigated=page.url()!==url||documentChanged;
          const {values, numbers} = await page.locator(Find.Fillable).evaluateAll(elements => {
            const values: string[] = [], numbers: string[] = [];
            for (const el of elements) {
              // A checkbox or radio submission value (often "on") is not displayed in the field.
              if (el instanceof HTMLInputElement && ['checkbox','radio','button','submit','reset','image'].includes(el.type)) continue;
              const value = (el as HTMLInputElement).value ?? el.textContent ?? '';
              // Short quantities also occur inside unrelated URLs, prices and product IDs.
              if (el instanceof HTMLInputElement && ['number','text','tel'].includes(el.type) &&
                  !el.autocomplete.includes('one-time-code') && /^\d{1,3}$/.test(value)) numbers.push(value);
              else if (value) values.push(value);
            }
            return {values, numbers};
          });
          if(method===Method.Fill)values.push(p.value);
          let after:Params={url:snapshot.url,title:snapshot.title ?? '',navigated,documentChanged,tree:snapshot.tree,truncated:snapshot.truncated};
          if (numbers.length) {
            const quantities = new Set(numbers);
            after.tree = after.tree.replace(/^(\s*- (?:textbox|searchbox|spinbutton|combobox)\b.*?: )"?(\d{1,3})"?$/gm,
              (line:string, prefix:string, value:string) => quantities.has(value) ? prefix + '[redacted]' : line);
          }
          for(const value of [...new Set(values)].filter(Boolean).sort((a,b)=>b.length-a.length)){
            for(const key of ['url','title','tree']){
              const escaped=JSON.stringify(value).slice(1,-1);
              after[key]=after[key].split(/(\[ref=[a-z0-9]+\])/g).map((part:string)=>/^\[ref=/.test(part)?part:part.replaceAll(value,'[redacted]').replaceAll(escaped,'[redacted]')).join('');
            }
          }
          const cut=Snapshot.cut(after.tree,Math.min(p.observe.maxChars??Find.ObserveChars,Find.Chars));
          after.tree=cut.tree;after.truncated||=cut.truncated;
          if(!this.observeAllowed(p,page.url()))throw Error('observation_denied');
          return after;
        };
        result.after=await Promise.race([observe(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('observation_timeout')),Find.ObserveMs);})]);
        result.observed=true;
      }catch(error){result.observed=false;result.observationError=error instanceof Error&&['scope_not_found','scope_ambiguous','scope_conflict','ref_stale','observation_timeout','observation_denied'].includes(error.message)?error.message:'observation_failed';}
      finally{if(timer)clearTimeout(timer);await doc?.dispose();mark?.('observe');}
    }
    if (result.feedback && (result.after?.documentChanged || !canReadFeedback())) delete result.feedback;
    return result;
  }
  event(p:Params):void{if(p.method==='Page.javascriptDialogClosed'&&!p.childSessionId)this.business.get(this.key(p))?.closedDialog();this.transports.get(this.key(p))?.event(p);}
  drop(clientId?:string,sessionId?:string):void{
    for(const [key,t]of this.transports){if(clientId&&t.grant.clientId!==clientId)continue;if(sessionId&&t.grant.sessionId!==sessionId)continue;const page=this.engines.get(key)?.page;if(page)void Html.drop(page);t.close();this.business.get(key)?.close();this.business.delete(key);this.transports.delete(key);this.engines.delete(key);}
  }
}

import type { Page } from 'playwright-core';
import type { Params } from './protocol.js';

/** Business methods exposed by the optional Playwright engine adapter. */
export class BusinessMethod {
  static readonly UploadStart = 'uploadStart';
  static readonly UploadChunk = 'uploadChunk';
  static readonly UploadFinish = 'uploadFinish';
  static readonly UploadDrop = 'uploadDrop';
  static readonly DownloadStart = 'downloadStart';
  static readonly DownloadRead = 'downloadRead';
  static readonly DownloadDrop = 'downloadDrop';
  static readonly Dialog = 'dialog';
}

export enum UploadMode {
  File = 'file', Directory = 'directory', Paste = 'paste',
}

export class BusinessLimit {
  static readonly FileBytes = 16 * 1024 * 1024;
  static readonly UploadBytes = 32 * 1024 * 1024;
  static readonly DownloadBytes = 16 * 1024 * 1024;
  static readonly ChunkBytes = 24 * 1024;
  // Keep a full directory within the session's write ledger, including short final chunks.
  static readonly DirectoryChunkBytes = 96 * 1024;
  static readonly StoreBytes = 32 * 1024 * 1024;
  static readonly Files = 8;
  static readonly DirectoryFiles = 128;
  static readonly Path = 512;
  static readonly Name = 180;
  static readonly Mime = 120;
  static readonly StoreMs = 60_000;
  static readonly Dialogs = 32;
}

export class BusinessSelector {
  static readonly Frame='frame=';
  static readonly Delimiter=' >> ';
}

type Download = { reader: import('playwright-core').JSHandle; name: string; mime: string; total: number; offset: number; reserve:number; expires: number };
type UploadFile = {name:string;mimeType:string;size:number;relativePath?:string;parts:Buffer[];received:number};
type Upload = { files: UploadFile[]; chunkBytes:number; total:number; received:number; expires:number; origin?:string };
type Dialog = { id: string; type: string; message: string; defaultValue: string; handle: import('playwright-core').Dialog; timer: ReturnType<typeof setTimeout> };

/** Page scoped file operations and JavaScript dialog control. */
export class Business {
  private downloads = new Map<string, Download>();
  private uploads = new Map<string, Upload>();
  private storedBytes = 0;
  private downloadBytes = 0;
  private dialogs = new Map<string, Dialog[]>();

  constructor(private readonly page: Page, private readonly key: string) {
    page.on('dialog', dialog => {
      const items = this.dialogs.get(key) ?? [];
      const item = { id: crypto.randomUUID(), type: dialog.type(), message: dialog.message().slice(0, 2000), defaultValue: dialog.defaultValue().slice(0, 500), handle: dialog, timer: setTimeout(()=>{},0) };
      items.push(item);
      item.timer = setTimeout(() => { const current=this.dialogs.get(key); if(current?.includes(item)){current.splice(current.indexOf(item),1);void dialog.dismiss().catch(()=>{});} }, 15_000);
      if (items.length > BusinessLimit.Dialogs) { const old=items.shift()!;clearTimeout(old.timer);void old.handle.dismiss().catch(()=>{}); }
      this.dialogs.set(key, items);
    });
  }

  async run(method: string, p: Params): Promise<Params> {
    this.sweep();
    if (method === BusinessMethod.UploadStart) return this.uploadStart(p);
    if (method === BusinessMethod.UploadChunk) return this.uploadChunk(p);
    if (method === BusinessMethod.UploadFinish) return this.uploadFinish(p);
    if (method === BusinessMethod.UploadDrop) return this.uploadDrop(p);
    if (method === BusinessMethod.DownloadStart) return this.downloadStart(p);
    if (method === BusinessMethod.DownloadRead) return this.downloadRead(p);
    if (method === BusinessMethod.DownloadDrop) return this.downloadDrop(p);
    if (method === BusinessMethod.Dialog) return this.dialog(p);
    throw Error('unsupported_method');
  }

  private uploadStart(p: Params): Params {
    const directory = p.files?.[0]?.relativePath !== undefined;
    const limit = directory ? BusinessLimit.DirectoryFiles : BusinessLimit.Files;
    if (!Array.isArray(p.files) || !p.files.length || p.files.length > limit) throw Error('invalid_upload');
    const paths = new Set<string>();
    const folders = new Set<string>();
    let root: string | undefined;
    const files: UploadFile[] = p.files.map((f: Params) => {
      if (typeof f?.name !== 'string' || !f.name || f.name.length > BusinessLimit.Name || /[\\/\0]/.test(f.name) ||
          !Number.isSafeInteger(f.size) || f.size < 0 || f.size > BusinessLimit.FileBytes) throw Error('invalid_upload');
      const path = f.relativePath;
      if (directory || path !== undefined) {
        if (!directory || typeof path !== 'string' || path.length > BusinessLimit.Path || /[\\:\x00-\x1f]/.test(path))
          throw Error('invalid_upload_path');
        const segments = path.split('/');
        root ??= segments[0];
        if (segments.length < 2 || segments[0] !== root || segments.at(-1) !== f.name ||
            segments.some(part => !part || part === '.' || part === '..') || paths.has(path) || folders.has(path))
          throw Error('invalid_upload_path');
        for (let slash = path.indexOf('/'); slash >= 0; slash = path.indexOf('/', slash + 1)) {
          const parent = path.slice(0, slash);
          if (paths.has(parent)) throw Error('invalid_upload_path');
          folders.add(parent);
        }
        paths.add(path);
      }
      const mimeType = typeof f.mimeType === 'string' && f.mimeType.length <= BusinessLimit.Mime ? f.mimeType : 'application/octet-stream';
      return { name: f.name, mimeType, size: f.size, relativePath: path, parts: [], received: 0 };
    });
    const total = files.reduce((sum, file) => sum + file.size, 0);
    if (total > BusinessLimit.UploadBytes || this.storedBytes + total > BusinessLimit.StoreBytes) throw Error('upload_store_full');
    const uploadId = crypto.randomUUID();
    const chunkBytes = directory ? BusinessLimit.DirectoryChunkBytes : BusinessLimit.ChunkBytes;
    this.uploads.set(uploadId, { files, total, chunkBytes, received: 0, expires: Date.now() + BusinessLimit.StoreMs, origin: p.origin });
    this.storedBytes += total;
    return { uploadId, chunkBytes };
  }

  private uploadChunk(p: Params): Params {
    const upload = this.uploads.get(p.uploadId);
    if (!upload || upload.expires <= Date.now()) throw Error('upload_unavailable');
    const file = upload.files[p.fileIndex];
    if (!file || p.offset !== file.received || typeof p.data !== 'string' || p.data.length > Math.ceil(upload.chunkBytes / 3) * 4 ||
        p.data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(p.data)) throw Error('invalid_upload_chunk');
    const part = Buffer.from(p.data, 'base64');
    if (!part.length || part.length > upload.chunkBytes || file.received + part.length > file.size) throw Error('invalid_upload_chunk');
    file.parts.push(part);
    file.received += part.length;
    upload.received += part.length;
    upload.expires = Date.now() + BusinessLimit.StoreMs;
    return { nextOffset: file.received, complete: file.received === file.size };
  }

  private async uploadFinish(p: Params): Promise<Params> {
    const upload = this.uploads.get(p.uploadId);
    if (!upload || upload.expires <= Date.now() || upload.received !== upload.total ||
        upload.files.some(f => f.received !== f.size)) throw Error('upload_incomplete');
    const mode = p.mode ?? UploadMode.File;
    const paste = mode === UploadMode.Paste;
    const directory = mode === UploadMode.Directory;
    const global = paste && p.selector === undefined;
    if (!Object.values(UploadMode).includes(mode) || (!global && (typeof p.selector !== 'string' || !p.selector.trim())))
      throw Error('invalid_params');
    let handle: import('playwright-core').ElementHandle<HTMLElement | SVGElement> | null = null;
    try {
      if (upload.origin !== p.origin) throw Error('page_forbidden');
      const first = upload.files[0];
      if (directory !== !!first.relativePath) throw Error('invalid_upload_path');
      if (paste && (upload.files.length !== 1 || !first.size || !/^image\/[a-z0-9][a-z0-9.+-]*$/i.test(first.mimeType)))
        throw Error('invalid_paste_image');
      const locator = this.fileLocator(global ? 'html' : p.selector);
      const unique = paste ? 'paste_target_not_unique' : 'file_input_not_unique';
      if (await locator.count() !== 1) throw Error(unique);
      handle = await locator.elementHandle();
      if (!handle) throw Error(unique);

      // Keep the transfer in the selected frame, off the page's global object.
      const files = upload.files.map(({name, mimeType, size, relativePath}) => ({ name, mimeType, size, relativePath }));
      const staged = await handle.evaluateHandle((el, {files, directory, paste}) => {
        let target: Element | null = el;
        if (directory && !(el instanceof HTMLInputElement)) {
          const inputs = el.querySelectorAll('input[type=file][webkitdirectory]');
          target = el instanceof HTMLLabelElement && el.control ? el.control : inputs.length === 1 ? inputs[0] : null;
        }
        let error = '';
        if (paste) {
          if (el.matches(':disabled')) error = 'paste_target_disabled';
        } else if (!(target instanceof HTMLInputElement) || target.type !== 'file') error = 'file_input_not_unique';
        else if (target.matches(':disabled')) error = 'file_input_disabled';
        else if (directory !== !!target.webkitdirectory) error = 'file_input_directory_mismatch';
        else if (!directory && !target.multiple && files.length > 1) error = 'file_input_single';
        return { target, error, entries: files.map(file => ({ ...file, parts: [] as BlobPart[] })) };
      }, { files, directory, paste });
      try {
        const error = await staged.evaluate(state => state.error);
        if (error) throw Error(error);
        for (const [index, file] of upload.files.entries()) {
          for (const part of file.parts) {
            await staged.evaluate(({entries}, {index, data}) => {
              const binary = atob(data);
              const bytes = new Uint8Array(binary.length);
              for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
              entries[index].parts.push(bytes);
            }, { index, data: part.toString('base64') });
          }
        }
        const outcome = await staged.evaluate(({target, entries}, {directory, paste, global}) => {
          if (!target?.isConnected || target.matches(':disabled')) return null;
          const transfer = new DataTransfer();
          for (const entry of entries) {
            const file = new File(entry.parts, entry.name, { type: entry.mimeType });
            if (file.size !== entry.size) return null;
            if (directory) Object.defineProperty(file, 'webkitRelativePath', { value: entry.relativePath, enumerable: true });
            transfer.items.add(file);
          }
          if (transfer.files.length !== entries.length) return null;
          if (paste) {
            let receiver = target;
            if (global) {
              receiver = document.activeElement ?? document.body ?? target;
              while (receiver.shadowRoot?.activeElement) receiver = receiver.shadowRoot.activeElement;
            } else if (receiver instanceof HTMLElement) receiver.focus({ preventScroll: true });
            if (!receiver.isConnected || receiver.matches(':disabled')) return null;
            const event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, composed: true, cancelable: true });
            if (event.clipboardData?.files.length !== 1) return null;
            receiver.dispatchEvent(event);
            return { dispatched: true, defaultPrevented: event.defaultPrevented };
          }
          if (!(target instanceof HTMLInputElement) || target.type !== 'file' || directory !== !!target.webkitdirectory ||
              (!directory && !target.multiple && entries.length > 1)) return null;
          target.files = transfer.files;
          if (target.files.length !== entries.length || Array.from(target.files).some((file, i) =>
            file.name !== entries[i].name || file.size !== entries[i].size ||
            (directory && file.webkitRelativePath !== entries[i].relativePath))) return null;
          target.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          target.dispatchEvent(new Event('change', { bubbles: true }));
          return {};
        }, { directory, paste, global });
        if (!outcome) throw Error(paste ? 'paste_not_dispatched' : 'file_input_not_applied');
        return { sideEffect: 'applied', ...outcome, files: files.map(f => ({
          name: f.name, bytes: f.size, ...(directory ? { relativePath: f.relativePath } : {}),
        })) };
      } finally { await staged.dispose(); }
    } finally {
      this.uploadDrop({ uploadId: p.uploadId });
      await handle?.dispose();
    }
  }

  private fileLocator(selector:string){
    if(selector.startsWith(BusinessSelector.Frame)){
      const parts=selector.slice(BusinessSelector.Frame.length).split(BusinessSelector.Delimiter);
      if(parts.length!==2||!parts[0]||!parts[1])throw Error('invalid_upload_selector');
      return this.page.frameLocator(parts[0]).locator(parts[1]);
    }
    return this.page.locator(selector);
  }

  private uploadDrop(p:Params):Params {const item=this.uploads.get(p.uploadId);if(!item)return{dropped:false};this.uploads.delete(p.uploadId);this.storedBytes-=item.total;return{dropped:true};}

  private async downloadStart(p: Params): Promise<Params> {
    if (typeof p.url !== 'string' || p.url.length > 4096) throw Error('invalid_download');
    const url = new URL(p.url, this.page.url());
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.origin !== new URL(this.page.url()).origin) throw Error('download_origin_denied');
    const reader = await this.page.evaluateHandle(async ({ url, cap, origin }) => {
      let r:Response;
      // Fetch enforces same-origin on every redirect before sending a request.
      try{r=await fetch(url,{credentials:'same-origin',mode:'same-origin',redirect:'follow'});}
      catch{throw Error('download_fetch_failed');}
      if (!r.ok) throw Error(`download_http_${r.status}`);
      if(new URL(r.url).origin!==origin)throw Error('download_redirect_denied');
      const length=Number(r.headers.get('content-length')??0);if(length>cap)throw Error('download_too_large');
      const disposition = r.headers.get('content-disposition') ?? '';
      const name = disposition.match(/filename\*?=(?:UTF-8''|\")?([^\";]+)/i)?.[1] ?? url.split('/').pop() ?? 'download';
      if(!r.body)throw Error('download_empty');
      return { reader:r.body.getReader(), name, mime:r.headers.get('content-type')??'application/octet-stream', length, read:0, cap, pending:new Uint8Array() };
    }, { url: url.href, cap: BusinessLimit.DownloadBytes, origin:url.origin });
    const info=await reader.evaluate((x:any)=>({name:x.name,mime:x.mime,length:x.length}));
    const reserve=info.length||BusinessLimit.DownloadBytes;
    if(reserve>BusinessLimit.DownloadBytes||this.downloadBytes+reserve>BusinessLimit.StoreBytes){await reader.dispose();throw Error('download_store_full');}
    const id = crypto.randomUUID();
    this.downloads.set(id, { reader, name:info.name.slice(0,BusinessLimit.Name), mime:info.mime.slice(0,BusinessLimit.Mime), total:info.length, offset:0, expires:Date.now()+BusinessLimit.StoreMs, reserve } as Download);
    this.downloadBytes+=reserve;
    this.sweep();
    return { downloadId: id, name: info.name.slice(0, BusinessLimit.Name), mimeType: info.mime, bytes: info.length || null, chunkBytes: BusinessLimit.ChunkBytes };
  }

  private async downloadRead(p: Params): Promise<Params> {
    const item = this.downloads.get(p.downloadId);
    if (!item || item.expires <= Date.now()) { await this.dropDownload(p.downloadId); throw Error('download_unavailable'); }
    if (!Number.isSafeInteger(p.offset) || p.offset !== item.offset) throw Error('invalid_download_offset');
    let chunk:Params;
    try{chunk=await item.reader.evaluate(async (x:any,n:number)=>{if(!x.pending?.length){const r=await x.reader.read();if(r.done)return{done:true,data:''};x.pending=r.value;}const part=x.pending.subarray(0,n);x.pending=x.pending.subarray(part.length);x.read+=part.length;if(x.read>x.cap){await x.reader.cancel();throw Error('download_too_large');}let s='';for(let i=0;i<part.length;i+=0x8000)s+=String.fromCharCode(...part.subarray(i,i+0x8000));return{done:false,data:btoa(s)};},BusinessLimit.ChunkBytes);}
    catch(error){await this.dropDownload(p.downloadId);throw error;}
    const bytes=Buffer.from(chunk.data,'base64');if(bytes.length>BusinessLimit.ChunkBytes)throw Error('download_chunk_invalid');
    item.offset+=bytes.length;item.expires=Date.now()+BusinessLimit.StoreMs;
    if(chunk.done){item.total=item.offset;await this.dropDownload(p.downloadId);return{offset:p.offset,nextOffset:item.offset,totalBytes:item.total,done:true,data:''};}
    return{offset:p.offset,nextOffset:item.offset,totalBytes:item.total||null,done:false,data:chunk.data};
  }

  private async downloadDrop(p: Params): Promise<Params> {const dropped=await this.dropDownload(p.downloadId);return{dropped};}
  private async dropDownload(id:string):Promise<boolean>{const item=this.downloads.get(id);if(!item)return false;this.downloads.delete(id);this.downloadBytes-=item.reserve;await item.reader.evaluate(async(x:any)=>{await x.reader.cancel();}).catch(()=>{});await item.reader.dispose();return true;}
  private sweep():void{const now=Date.now();for(const [id,x]of this.downloads)if(x.expires<=now)void this.dropDownload(id);for(const [id,x]of this.uploads)if(x.expires<=now)this.uploadDrop({uploadId:id});}

  private async dialog(p: Params): Promise<Params> {
    const items = this.dialogs.get(this.key) ?? [];
    if (p.action === 'list') return { dialogs: items.map(({id,type,message,defaultValue}) => ({id,type,message,defaultValue})) };
    const i = items.findIndex(x => x.id === p.dialogId);
    if (i < 0 || !['accept', 'dismiss'].includes(p.action)) throw Error('dialog_unavailable');
    const [item] = items.splice(i, 1);
    this.dialogs.set(this.key, items);
    clearTimeout(item.timer);
    try{
      if(p.action==='accept') await item.handle.accept(typeof p.promptText==='string'?p.promptText.slice(0,2000):undefined);
      else await item.handle.dismiss();
    }catch{throw Error('dialog_unavailable');}
    return { sideEffect: 'applied', action: p.action };
  }

  closedDialog():void {const item=this.dialogs.get(this.key)?.shift();if(item)clearTimeout(item.timer);}

  close(): void { for(const id of this.downloads.keys())void this.dropDownload(id);for(const id of this.uploads.keys())this.uploadDrop({uploadId:id});const items=this.dialogs.get(this.key)??[];this.dialogs.delete(this.key);for(const item of items){clearTimeout(item.timer);void item.handle.dismiss().catch(()=>{});} }
}

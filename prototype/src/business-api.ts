import { z } from 'zod';
import { BusinessLimit as Limit, BusinessMethod as M, UploadMode } from './business.js';

export class BusinessApi {
  static readonly PopupCandidates='popupCandidates';
  static readonly AdoptPopup='adoptPopup';
  static readonly Names=[...Object.values(M).filter((v):v is string=>typeof v==='string'),BusinessApi.PopupCandidates,BusinessApi.AdoptPopup];
  static readonly Page={sessionId:z.string().min(1),pageId:z.string().min(1)};
  static readonly Write={...BusinessApi.Page,seq:z.number().int().positive()};
  static readonly Descriptions:Record<string,[string,string]>={
    [M.UploadStart]:['Stage files. For directories give each file a relativePath like root/sub/file.txt. For paste send one image with mimeType. Returns uploadId and chunkBytes.','暂存文件。上传目录时每个文件都要提供 relativePath，如 root/sub/file.txt。粘贴时传一张带 mimeType 的图片。返回 uploadId 和 chunkBytes。'],
    [M.UploadChunk]:['Append base64 data at the exact byte offset; use the returned nextOffset.','按字节偏移追加 base64 数据，下一块使用返回的 nextOffset。'],
    [M.UploadFinish]:['Use mode file (default) or directory with a unique selector, or paste to dispatch an image paste to a selector or the focused element. Omit selector for global paste. Frame syntax is frame=iframe-selector >> target-selector. Verify receipt in the app.','file（默认）和 directory 需要唯一选择器。paste 向指定控件粘贴图片，省略 selector 时从当前焦点向全页冒泡。跨帧用 frame=iframe-selector >> target-selector。请核对应用接收结果。'],
    [M.UploadDrop]:['Discard a staged upload.','清除暂存上传。'],
    [M.DownloadStart]:['Fetch a same-origin HTTP GET file using page credentials; returns downloadId.','使用页面登录态发起同源 HTTP GET 下载，返回 downloadId。'],
    [M.DownloadRead]:['Read one base64 chunk at the exact byte offset until done; use nextOffset.','按字节偏移读取 base64 分块，使用 nextOffset 继续，直到 done。'],
    [M.DownloadDrop]:['Cancel and release a download stream.','取消并释放下载流。'],
    [M.Dialog]:['List, accept or dismiss JavaScript dialogs. Choose dialogId from list; promptText answers prompts.','列出、接受或关闭 JavaScript 对话框；dialogId 从 list 获取，promptText 用于 prompt 输入。'],
    [BusinessApi.PopupCandidates]:['List HTTP(S) popups opened by this session. Discovery does not grant control.','列出当前会话页面打开的 HTTP(S) 弹窗，发现后需显式接管。'],
    [BusinessApi.AdoptPopup]:['Adopt one candidate popup into this session using its tabId and openerPageId.','使用候选弹窗的 tabId 和 openerPageId 将其接管到当前会话。'],
  };
  static readonly Schemas:Record<string,z.ZodType>={
    [BusinessApi.PopupCandidates]:z.object({sessionId:z.string().min(1)}).strict(),
    [BusinessApi.AdoptPopup]:z.object({sessionId:z.string().min(1),seq:z.number().int().positive(),openerPageId:z.string().min(1),tabId:z.number().int().nonnegative()}).strict(),
    [M.UploadStart]:z.object({...BusinessApi.Write,files:z.array(z.object({
      name:z.string().min(1).max(Limit.Name), mimeType:z.string().max(Limit.Mime).optional(),
      size:z.number().int().min(0).max(Limit.FileBytes), relativePath:z.string().min(1).max(Limit.Path).optional(),
    }).strict()).min(1).max(Limit.DirectoryFiles)}).strict().refine(p =>
      p.files.length <= Limit.Files || p.files.every(f => f.relativePath !== undefined)),
    [M.UploadChunk]:z.object({...BusinessApi.Write,uploadId:z.string(),fileIndex:z.number().int().min(0).max(Limit.DirectoryFiles-1),
      offset:z.number().int().nonnegative(),data:z.string().max(Math.ceil(Limit.DirectoryChunkBytes/3)*4)}).strict(),
    [M.UploadFinish]:z.object({...BusinessApi.Write,uploadId:z.string(),mode:z.enum(UploadMode).optional(),
      selector:z.string().min(1).max(2000).regex(/\S/).optional()}).strict().refine(p =>
      p.selector !== undefined || p.mode === UploadMode.Paste),
    [M.UploadDrop]:z.object({...BusinessApi.Write,uploadId:z.string()}).strict(),
    [M.DownloadStart]:z.object({...BusinessApi.Write,url:z.string().min(1).max(4096)}).strict(),
    [M.DownloadRead]:z.object({...BusinessApi.Write,downloadId:z.string(),offset:z.number().int().nonnegative()}).strict(),
    [M.DownloadDrop]:z.object({...BusinessApi.Write,downloadId:z.string()}).strict(),
    [M.Dialog]:z.object({...BusinessApi.Write,action:z.enum(['list','accept','dismiss']),dialogId:z.string().optional(),promptText:z.string().max(2000).optional()}).strict(),
  };
  static valid(method:string,params:unknown):void {if(!BusinessApi.Schemas[method]?.safeParse(params).success)throw Error('invalid_params');}
}

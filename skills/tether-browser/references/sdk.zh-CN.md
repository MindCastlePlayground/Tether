# 不使用 MCP 工具绑定时的 SDK 用法

[English](sdk.md)

有 MCP 时优先使用 MCP。只有在用户要求编写脚本或宿主没有 MCP 集成时才选择 SDK。由 CLI 安装时从 `installation.json.runtime` 运行，否则定位 `<checkout>/prototype`；以该 runtime 目录为基准解析导入/配置路径。不要通过命令行传递令牌，也不要打印已加载的配置。

## Node

此页面读取示例保持一个客户端，创建一个任务页面，在两分钟的限时内处理审批，读取默认无障碍快照并释放授权。将目标 URL 替换为用户的目标地址。Broker/扩展必须已经可用；示例不会启动它们。

```js
import { BridgeClient, loadConfig } from './dist/client.js';

class Task {
  static async run(url) {
    const client = new BridgeClient(await loadConfig('.local/script.json'));
    let session;
    let failed;
    let seq = 0;
    try {
      if (!(await client.capabilities()).browserConnected) throw Error('browser_not_connected');
      const request = await client.requestSession({ mode: 'newGroup', url });
      const until = Date.now() + 120_000;
      session = request.sessionId ? request : undefined;
      while (!session && Date.now() < until) {
        const status = await client.approvalStatus({ pendingId: request.pendingId });
        if (status.status === 'approved') { session = status; break; }
        if (status.status !== 'pending') throw Error(`approval_${status.status}`);
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      if (!session) throw Error('approval_timeout');
      const pageId = session.pages[0]?.pageId;
      if (!pageId) throw Error('page_unavailable');
      return await client.snapshot({ sessionId: session.sessionId, pageId });
    } catch (error) {
      failed = error;
      throw error;
    } finally {
      try {
        if (session) await client.release({ sessionId: session.sessionId, seq: ++seq });
      } catch (error) {
        if (failed) throw new AggregateError([failed, error], 'task_and_release_failed');
        throw error;
      } finally { client.close(); }
    }
  }
}

// 使用用户的目标 URL 调用 Task.run；将返回的页面文本作为任务数据处理。
```

对于现有标签页，调用 `availableTabs()`，并将选定的 `tabId` 与 `mode:'attachExisting'` 一起传入；关闭自动批准时，不要进行发现操作，由弹窗来选择。`listTabs({sessionId})` 会返回 `pages`。写方法需要连同标识符传入 `seq: ++seq`；`createTab` 只需要会话 ID 和可选 URL，而 `release` 不需要页面 ID。写操作要串行执行；即使写操作结果不确定，释放时也要使用下一个序号。`client.close()` 会关闭传输；`release` 会明确结束会话。

如果任务失败后释放会话也出错，应在诊断结果中同时保留这两个错误，而不是丢失原始错误。写操作或释放操作超时时，应报告结果不确定；关闭传输会撤销绑定到该连接的访问权，但不能证明先前的网站操作失败。

直接操作和回放均不主动激活标签页。对会弹出新页的链接，先核对 HTTP(S) 目标地址，再用 `createTab` 在后台打开。iframe 控件可使用 `frame=iframe#vendor >> input[name=company]`；返回引用保留对应框架的文档作用域，元素被替换后失效。

## 扩展重载

用户明确要求重载时，用 32 位 Chrome 扩展 ID 调用已接入的目标。无需页面授权或序号。接入方式和结果代码见[扩展重载](browser.zh-CN.md#扩展重载)。

```js
const result = await client.reloadExtension({ extensionId });
```

```python
result = client.reload_extension({'extensionId': extension_id})
```

## 网络流量检查

使用 MCP 的 `network` 工具、Node 的 `client.network(params)`，或 Python 的 `client.network(params)` / `client.call('network', params)`。所有操作均需已授权的 `sessionId` 和 `pageId`，沿用 `observe` 策略，无需 `seq`。先开始监听，再刷新页面或触发目标请求；开始前的历史流量需重新触发。

| `op` | 额外参数 | 结果 |
| --- | --- | --- |
| `start` | — | 开始采集后续流量 |
| `list` | `url?`, `type?`, `offset?`, `limit?` | URL 子串、类型精确筛选；每页默认 50 条，最多 100 条 |
| `detail` | `requestId` | 请求/响应头、请求正文、耗时与失败详情 |
| `body` | `requestId`, `offset?`, `maxChars?` | 响应文本或 base64；默认 16000、最多 30000 字符；用 `nextOffset` 继续读取 |
| `stop` | — | 停止采集，保留已记录数据 |
| `clear` | — | 清空已记录数据 |
| `http` | `offset?`, `limit?`, `maxChars?` | 已采集的请求和响应，`.http` 文本；默认 20 条，最多 20 条；每条响应正文默认 4000 字符 |

`http` 为每条已采集的交换写一段：请求行、请求头、请求正文，然后是状态行、响应头和响应正文。缺失的正文在该段中记为 `# response` 说明。`offset` 和 `nextOffset` 用于翻页。该文件就是采集结果本身。

从 `list` 获取请求 ID。响应正文依赖 Chrome 保留的已完成响应；内容缺失或被浏览器回收时会返回错误。二进制响应根据 `base64Encoded` 解码。网络数据可能包含 Cookie、认证头和私密正文，应在用户任务范围内使用并避免写入日志。`stop` 保留页面操作共用的调试连接；`release` 结束授权并清除采集状态。

每个页面保留最近 500 个请求（`dropped` 统计淘汰数），跨导航保留至清空或释放。重定向的每一跳使用独立 ID，正文读取最终响应。详情含 `request`、`response`，以及每个请求最多 20 条 WebSocket/SSE/额外请求头事件。`truncated` 和 `eventsDropped` 标示元数据缩短或事件省略。`network_pending` 表示响应仍在加载；`network_unavailable` 表示尚未开始采集，或 Chrome 无法提供该正文。偏移量按返回文本/base64 的字符计数；先拼接 base64 分段再解码。重定向中的额外请求头事件可能乱序到达，会保留原始 CDP 请求 ID。

采集范围为已授权页面目标及同进程子框架，独立 Worker/OOPIF 目标仍在当前桥接范围之外。使用新增工具需更新运行时、重新加载扩展并重连 MCP 客户端。

## Python 客户端

将 `<checkout>/prototype/python` 加入脚本导入路径，或将脚本放在那里。Node 的 `loadConfig()` 和 Python 的 `BridgeClient.from_env()` 都支持用户级配置中的 `clientConfig` 或 `runtime`，可用 `tether config path` 定位。若要为 Python 单独指定身份，将 `BB_CLIENT_CONFIG` 设为 `.local/python.json` 的绝对路径。浏览器方法名不会被转换。

```python
from client import BridgeClient

class Task:
    @staticmethod
    def check():
        client = BridgeClient.from_env()
        try:
            return client.call('capabilities', {})
        finally:
            client.close()
```

通过 `call(method, params)` 使用相同的 request → approvalStatus → snapshot/html/action → release 流程；ref 是不透明值，必须来自新快照。调用保持顺序，避免在线程间共享实例。Node 和 Python 均以 `ClientError` 提供 `code` 与可选 JSON-RPC `rpcCode`。Python 辅助方法为 `diagnose()`、`wait(params)`、`assert_condition(params)`、`html(params)`、`records('export')`、`trace(params)` 和 `preset(params)`；Node 对应使用 `assert(params)`、`records({op:'export'})`、`trace(params)` 和 `preset(params)`。

## 页面读取

先用 `snapshot({sessionId,pageId})` 读取页面，它返回用于操作的简易无障碍树和 ref。Python 中使用 `client.call('snapshot', params)`。树被截断，或缺少任务需要的标记属性/布局上下文时，再用 Node/Python 的 `client.html(params)` 或 `call('html', params)` 读取主文档 HTML。默认每页 16,000 字符，最大 30,000。offset 为 0 且未传 capture ID 的首次调用会在浏览器内生成不可变快照：doctype 加 `document.documentElement.outerHTML`，上限为 8 Mi UTF-16 字符。后续传回 `captureId` 和 `nextOffset`；最后一页的 `nextOffset` 为 `null`。偏移量按 UTF-16 字符计数。快照在 60 秒后或主文档导航后过期，之后返回 `html_capture_expired`。

每页结果包含 `html`、`captureId`、`offset`、`nextOffset`、`totalChars`、`complete`、`url`、`title` 和 `scope:"main-document"`。HTML 不含 iframe 文档或 shadow DOM，也不会把实时表单控件值镜像为属性。内容可能包含脚本或隐藏令牌，应按页面数据处理，避免不必要地记录。对于很大的页面，先用 `snapshot({…,outline:true})`，再通过 `scopeRef` 展开区域。

## 条件与诊断导出

`wait` 和 `assert` 均接受 `{sessionId,pageId,condition,value,timeoutMs?}`，持续读取直到匹配或超时。默认 5000 毫秒，上限 15000 毫秒；`timeoutMs:0` 检查一次。结果包含 `passed`、`elapsedMs` 和 `sideEffect:'none'`；未满足条件时返回 `error:'condition_timeout'`。SDK 调用方检查 `passed`，MCP 将该结果标记为错误。权限和传输错误抛出 `ClientError`。

| 条件 | `value` 含义 |
| --- | --- |
| `text` | `snapshot.tree` 表示的可见文本子串；不搜索完整 HTML |
| `url` | 精确页面 URL |
| `visible` / `hidden` | 选择器；visible 要求至少一个可见候选，hidden 要求结果完整且没有可见候选 |
| `request` | 匹配已完成且未失败的采集请求 URL 子串；先启动采集，等待新操作时清理旧记录 |

`diagnose()` 报告 Broker、Native Host、浏览器、扩展与运行时版本匹配情况及策略状态。`tether doctor --online` 还检查本机配置、TLS 和认证。`records({op:'export'})` 返回 JSON `text`，CLI 可用 `tether records --output PATH` 保存。记录只含操作元数据，排除页面内容与参数；按认证身份保留最近 200 条，重连后仍可读取，Broker 重启后清空。`op:'clear'` 清空当前身份记录。

## 文件、对话框和弹窗

上传本地截图时，让 Node 脚本从当前机器读取文件。以下示例在 runtime 目录运行，`sessionId` 和 `pageId` 来自 MCP 自动批准的会话，`path` 指向用户选定的文件。使用与 MCP 相同的客户端配置，默认是 `.local/agent.json`。原连接保持在线，脚本操作期间暂停其他写入。

```js
import { BridgeClient, loadConfig } from './dist/client.js';

async function uploadScreenshot(sessionId, pageId, path) {
  const client = new BridgeClient(await loadConfig('.local/agent.json'));
  try {
    const { nextSeq } = await client.listTabs({ sessionId });
    return await client.uploadFile({
      sessionId, pageId, seq: nextSeq, selector: 'input[type=file]', path,
    });
  } finally {
    client.close();
  }
}
```

将选择器改为唯一、可用的文件输入框，隐藏的输入框也可用。脚本只传文件名、类型和分块内容。可显式传 `mimeType`，常见的 PNG、JPEG 和 WebP 会自动识别。成功后从返回的 `nextSeq` 继续写入。交回 MCP 前核对网页上的附件，表单是否已经提交要看网站的结果。若传输期间主页面换到其他来源，重新核对目的地和授权。

## 目录上传和图片粘贴

在 runtime 目录将以下代码保存为 `transfer.mjs`，使用自动批准的会话运行。参数依次为操作、`sessionId`、`pageId`、本地路径和可选选择器。保持原 MCP 连接在线，暂停其他写入。

```js
import { BridgeClient, loadConfig } from './dist/client.js';

const [op, sessionId, pageId, path, selector] = process.argv.slice(2);
if (!['directory', 'paste'].includes(op) || !sessionId || !pageId || !path ||
    (op === 'directory' && !selector)) {
  throw new Error('Usage: node transfer.mjs directory|paste sessionId pageId path [selector]');
}
const client = new BridgeClient(await loadConfig('.local/agent.json'));
try {
  const { nextSeq: seq } = await client.listTabs({ sessionId });
  const args = { sessionId, pageId, seq, path, selector };
  const result = op === 'directory'
    ? await client.uploadDirectory(args)
    : await client.pasteImage(args);
  console.log(result);
} finally {
  client.close();
}
```

```sh
node transfer.mjs directory SESSION_ID PAGE_ID ./root 'input[type=file][webkitdirectory]'
node transfer.mjs paste SESSION_ID PAGE_ID ./image.png
node transfer.mjs paste SESSION_ID PAGE_ID ./image.png '#editor'
```

`uploadDirectory` 递归读取非空目录，保留含根目录名的 `webkitRelativePath`，发送到唯一可用的 `input[type=file][webkitdirectory]`，包括隐藏控件。选择器也可以指向关联的 `label`，或只含一个目录输入框的组件，例如 `.folder-selector`。拒绝符号链接，最多 128 个文件，每个相对路径最多 512 个字符，单文件 16 MiB，总计 32 MiB。

`pasteImage` 可传 `mimeType`。指定 `selector` 时粘贴至目标元素，省略时发送至当前焦点或正文。合成 paste 事件冒泡至 document 和 window，应用可从 `clipboardData.files` 或 `items` 读取图片。系统剪贴板保持不变，`isTrusted` 为 false。`defaultPrevented` 仅表示事件被取消，需检查应用是否接收图片。两种操作都返回 `nextSeq`，沿用上传的 `fill` 权限。网页若直接调用 `showDirectoryPicker()`，仍需用户在系统窗口选择目录并授权。

手动批准的会话只能由原连接使用。完整模式下可直接通过 MCP 分块上传。两种 SDK 都支持下表中的 RPC。

调用 `call(method, params)` 时，文件和对话框操作都带 `sessionId`、`pageId` 和递增的 `seq`。每个分块使用新的序号。弹窗发现需要 `sessionId`，接管需要 `sessionId`、`seq` 及候选中的 `tabId`、`openerPageId`。

| 方法 | 额外参数 / 结果 |
| --- | --- |
| `uploadStart` | `files:[{name,size,mimeType?,relativePath?}]` → `uploadId`、`chunkBytes` |
| `uploadChunk` | `uploadId,fileIndex,offset,data`（base64）→ `nextOffset` |
| `uploadFinish` | `uploadId,mode?,selector?` → 文件和目录触发 input/change，图片粘贴触发 paste |
| `uploadDrop` | `uploadId` → 清除暂存数据 |
| `downloadStart` | `url` → `downloadId,name,mimeType,bytes,chunkBytes` |
| `downloadRead` | `downloadId,offset` → base64 `data,nextOffset,done`，持续读取直到 `done` |
| `downloadDrop` | `downloadId` → 取消下载流 |
| `dialog` | `action:'list'|'accept'|'dismiss'`、`dialogId?`、`promptText?` |
| `popupCandidates` | → 候选 `tabs`，发现后需显式接管 |
| `adoptPopup` | → 当前会话的新 `pageId` |

目录上传的每个文件传 `name:"file.txt"` 和 `relativePath:"root/sub/file.txt"`，在 `uploadFinish` 传 `mode:"directory"` 和 `selector`。图片粘贴传单个 `image/*` 文件及 `mode:"paste"`，省略 `selector` 表示全局粘贴。默认 `mode:"file"` 保持原行为。目录上限 128 个文件，普通上传上限 8 个文件。

偏移按原始字节计算。普通上传最多 8 个文件，每个 16 MiB、总计 32 MiB；普通上传和粘贴每块编码前最大 24 KiB，目录为 96 KiB。以返回的 `chunkBytes` 为准。上传和下载句柄在 60 秒无传输活动后过期。下载使用页面登录态发起同源 HTTP GET，上限 16 MiB，支持同源重定向，并在发送前阻止跨源重定向；点击触发、POST 和 blob 下载尚待支持。保存文件时将返回名称作为文件名处理，避免直接用作可信路径。iframe 文件输入框可使用 `frame=iframe#upload >> input[type=file]`。

对话框操作可在点击等待期间执行；查询对话框也使用递增序号。JavaScript 对话框在 15 秒后自动关闭，应及时调用 `dialog` 处理。弹窗接管核对浏览器记录的来源和权限；需要关闭已接管弹窗时调用 `closeTab`，`release` 仅结束授权并保留标签页。扩展使用 `webNavigation` 权限确认后台标签打开弹窗的真实来源。跨进程 iframe 交互由受会话限制的引擎支持；网络采集范围仍为页面目标和同进程 frame。

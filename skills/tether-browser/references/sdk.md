# SDK usage without an MCP tool binding

[简体中文](sdk.zh-CN.md)

Use MCP when available. Choose SDKs for a user-requested script or a host without MCP integration. Run from `installation.json.runtime` when installed by the CLI, otherwise locate `<checkout>/prototype`; resolve imports/config paths against that runtime directory. Never pass a token on the command line or print the loaded config.

## Node

This page-read example keeps one client, creates one task page, handles approval with a two-minute bound, takes a default accessibility snapshot, and releases authorization. Replace the target URL with the user's destination. Broker/extension must already be available; the example does not start them.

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

// Invoke Task.run with the user's URL; handle the returned page text as task data.
```

For an existing tab, use `availableTabs()` and pass the selected `tabId` with `mode:'attachExisting'`; when auto-approval is off, omit discovery and let the popup choose. `listTabs({sessionId})` returns `pages`. Write methods take `seq: ++seq` along with IDs; `createTab` needs only the session ID and optional URL, while `release` needs no page ID. Serialize those writes and use the next sequence value for release even after an uncertain write. `client.close()` closes the transport; `release` ends the session explicitly.

If a release error follows a task failure, retain both in the diagnostic result rather than losing the original failure. Report uncertainty if a write or release timed out; closing the transport revokes connection-bound access but does not prove an earlier website action failed.

Direct and replayed interactions leave tab selection to the browser. For a link that opens a popup, use its verified HTTP(S) destination with `createTab` to open it in the background. Frame controls accept `frame=iframe#vendor >> input[name=company]`; returned refs keep the frame document scope and expire when the element is replaced.

## Extension reload

For an explicitly requested reload, call the opted-in extension by its 32-letter Chrome ID. No page grant or sequence is needed. See [extension reload](browser.md#extension-reload) for integration and outcome codes.

```js
const result = await client.reloadExtension({ extensionId });
```

```python
result = client.reload_extension({'extensionId': extension_id})
```

## Network inspection

Use the MCP `network` tool, Node `client.network(params)`, or Python `client.network(params)` / `client.call('network', params)`. All operations require the same authorized `sessionId` and `pageId` and use the `observe` policy. No `seq` is required. Start before reloading or triggering the requests you want to inspect; earlier traffic cannot be reconstructed.

| `op` | Additional arguments | Result |
| --- | --- | --- |
| `start` | — | Begin collecting future traffic |
| `list` | `url?`, `type?`, `offset?`, `limit?` | URL substring/type exact filters; default 50, maximum 100 entries per page |
| `detail` | `requestId` | Request/response headers, payload, timing and failure details |
| `body` | `requestId`, `offset?`, `maxChars?` | Response text or base64; default 16000, maximum 30000 characters; continue using `nextOffset` |
| `stop` | — | Stop collecting; retain captured records |
| `clear` | — | Clear captured records |
| `http` | `offset?`, `limit?`, `maxChars?` | Captured requests and responses as `.http` text; default 20 entries, maximum 20; each response body defaults to 4000 characters |

`http` writes one section per captured exchange: the request line, headers and body, then the status line, response headers and body. A missing body is a `# response` note in that section. `offset` and `nextOffset` page through the capture. The file is the capture itself.

Read request IDs from `list`. Body retrieval depends on Chrome retaining the completed response; a missing/evicted response returns an error. Respect `base64Encoded` when decoding binary responses. Network data may contain cookies, authorization headers and private payloads; handle it within the user's task scope and avoid logging it. `stop` preserves the shared debugger used by page actions; `release` ends authorization and deletes capture state.

Each page retains the latest 500 requests (`dropped` counts evictions) across navigation until clear/release. Redirect hops have separate IDs; bodies are available for the final response. Details include `request`, `response`, and up to 20 WebSocket/SSE/extra-header events per request. `truncated` and `eventsDropped` report shortened metadata or omitted events. `network_pending` means the response is still loading; `network_unavailable` means capture has not started or Chrome cannot supply that body. Offsets count characters in the returned text/base64 representation; join base64 chunks before decoding. Extra-header events can arrive out of order during redirects and retain their original CDP request ID.

Capture covers the authorized page target and same-process frames. Separate worker/OOPIF targets remain outside the current bridge scope. Update the runtime, reload the extension and reconnect MCP clients to use newly added tools.

## Python client

Add `<checkout>/prototype/python` to your script's import path or place a script there. Node `loadConfig()` and Python `BridgeClient.from_env()` support `clientConfig` or `runtime` in the user settings located by `tether config path`. To select a separate Python identity, set `BB_CLIENT_CONFIG` to the absolute path of `.local/python.json`. No browser method names are translated.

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

Use the same request → approvalStatus → snapshot/html/action → release workflow via `call(method, params)`; ref values are opaque and must come from a fresh snapshot. Keep calls sequential and do not share an instance across threads. Node and Python raise `ClientError` with `code` and optional JSON-RPC `rpcCode`. Python support helpers are `diagnose()`, `wait(params)`, `assert_condition(params)`, `html(params)`, `records('export')`, `trace(params)` and `preset(params)`; Node uses `assert(params)`, `records({op:'export'})`, `trace(params)` and `preset(params)`.

## Page reading

Use `snapshot({sessionId,pageId})` first. It returns the compact accessibility tree and refs used for actions. In Python, call `client.call('snapshot', params)`. If that tree is truncated or lacks markup attributes or layout context needed by the task, read the main-document HTML with Node `client.html(params)`, Python `client.html(params)`, or `call('html', params)`. The default page size is 16,000 characters and the maximum is 30,000. The first call at offset 0 without a capture ID creates an immutable browser-side snapshot of the doctype and `document.documentElement.outerHTML`, capped at 8 Mi UTF-16 code units. Continue with the returned `captureId` and `nextOffset`; the latter is `null` on the last page. Offsets count UTF-16 code units. A capture expires after 60 seconds or main-document navigation and then returns `html_capture_expired`.

Each page result includes `html`, `captureId`, `offset`, `nextOffset`, `totalChars`, `complete`, `url`, `title`, and `scope:"main-document"`. The HTML excludes iframe documents and shadow DOM and does not mirror live form-control values into attributes. It may include scripts or hidden tokens; treat it as page data and avoid unnecessary logging. For very large pages, use `snapshot({…,outline:true})` and expand a region by `scopeRef` before choosing HTML.

## Conditions and diagnostic export

Both `wait` and `assert` accept `{sessionId,pageId,condition,value,timeoutMs?}` and retry a read until matched or timed out. Timeout defaults to 5000 ms, maximum 15000 ms; `timeoutMs:0` checks once. Results contain `passed`, `elapsedMs` and `sideEffect:'none'`; an unmet condition returns `error:'condition_timeout'`. Inspect `passed` in SDK code; MCP marks this result as an error. Access and transport errors raise `ClientError`.

| Condition | Meaning of `value` |
| --- | --- |
| `text` | Substring in visible text represented by `snapshot.tree`; it does not search full HTML |
| `url` | Exact page URL |
| `visible` / `hidden` | Selector; visible means at least one visible candidate, hidden requires an untruncated result with no visible candidate |
| `request` | URL substring matching a completed, non-failed captured request; start capture first and clear old records when waiting for a new action |

`diagnose()` reports Broker, Native Host, browser, extension/runtime version matching and policy state. `tether doctor --online` also tests local configuration, TLS and authentication. `records({op:'export'})` returns JSON `text`; the CLI saves it with `tether records --output PATH`. Records contain operation metadata, exclude page data and parameters, retain the latest 200 entries per authenticated identity across reconnects, and reset when Broker restarts. `op:'clear'` clears that identity's records.

## Files, dialogs and popups

To upload a local screenshot, run this Node helper from the runtime directory. Use the `sessionId` and `pageId` from an automatically approved MCP session and the path of the file the user selected. Load the same client configuration as MCP, normally `.local/agent.json`. Keep the original connection open and pause other writes while the script runs.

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

Choose a selector for one enabled file input. Hidden inputs work too. The script sends the filename, type and chunks. Specify `mimeType` if needed. The helper recognizes PNG, JPEG and WebP by extension. Continue writing at the returned `nextSeq`. Check the attachment in the page and verify submission separately. If the top-level origin changes during transfer, check the destination and grant again.

## Directory uploads and image paste

Save the following as `transfer.mjs` in the runtime directory and use an automatically approved session. Arguments are the operation, `sessionId`, `pageId`, local path and optional selector. Keep the original MCP connection open and pause other writes.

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

`uploadDirectory` recursively reads a nonempty directory and preserves `webkitRelativePath` including the root name. It targets one enabled `input[type=file][webkitdirectory]`, including hidden controls. The selector can also target the associated `label` or a component such as `.folder-selector` containing a single directory input. Symbolic links are rejected. Limits are 128 files, 512 characters per relative path, 16 MiB per file and 32 MiB total.

`pasteImage` accepts an optional `mimeType`. A selector targets an element. Without one, paste goes to the current focus or document body. The synthetic paste event bubbles to document and window. Applications can read the image through `clipboardData.files` or `items`. The system clipboard stays unchanged and `isTrusted` is false. `defaultPrevented` only signals event cancellation. Check whether the application received the image. Both operations return `nextSeq` and use the upload `fill` permission. When a page calls `showDirectoryPicker()` directly, the user still chooses and authorizes a folder in the native dialog.

Manual approvals stay on the original connection. The full MCP profile supports chunked uploads directly. Both SDKs support the following RPCs.

Use `call(method, params)` with `sessionId`, `pageId` and increasing `seq` for file and dialog calls. Each chunk uses a new sequence number. Popup discovery requires `sessionId`. Adoption requires `sessionId`, `seq`, `tabId` and `openerPageId` from the candidate.

| Method | Additional parameters / result |
| --- | --- |
| `uploadStart` | `files:[{name,size,mimeType?,relativePath?}]` → `uploadId`, `chunkBytes` |
| `uploadChunk` | `uploadId,fileIndex,offset,data` (base64) → `nextOffset` |
| `uploadFinish` | `uploadId,mode?,selector?` → dispatches input/change for files and folders or paste for an image |
| `uploadDrop` | `uploadId` → discards staged data |
| `downloadStart` | `url` → `downloadId,name,mimeType,bytes,chunkBytes` |
| `downloadRead` | `downloadId,offset` → base64 `data,nextOffset,done`; continue until `done` |
| `downloadDrop` | `downloadId` → cancels stream |
| `dialog` | `action:'list'|'accept'|'dismiss'`, `dialogId?`, `promptText?` |
| `popupCandidates` | → candidate `tabs`; discovery leaves authorization unchanged |
| `adoptPopup` | → new session-scoped `pageId` |

For directories, send each file with `name:"file.txt"` and `relativePath:"root/sub/file.txt"`, then pass `mode:"directory"` and `selector` to `uploadFinish`. For paste, send one `image/*` file and use `mode:"paste"`. Omit `selector` for global paste. The default `mode:"file"` keeps existing behavior. Directory uploads allow 128 files and regular uploads allow 8.

Offsets count raw bytes. Regular upload allows 8 files, 16 MiB each and 32 MiB total. Chunks are at most 24 KiB before base64 for files and paste, or 96 KiB for directories. Use the returned `chunkBytes`. Upload/download handles expire after 60 seconds without transfer activity. Downloads use same-origin HTTP GET with page credentials, have a 16 MiB limit, follow same-origin redirects, and block cross-origin redirects before sending them. They do not capture click-triggered, POST or blob downloads. Save returned filenames as names rather than trusted filesystem paths. A file input in an iframe can use `frame=iframe#upload >> input[type=file]`.

Dialog handling can run while a click is pending; use increasing sequence numbers even for dialog queries. JavaScript dialogs expire after 15 seconds and are dismissed; handle them promptly with `dialog`. Popup adoption checks the browser-recorded source and permissions. Use `closeTab` to close an adopted popup; `release` ends authorization and retains tabs. The extension uses `webNavigation` permission to identify the actual source of popups opened by background tabs. Cross-process iframe interaction is supported through the scoped engine; network capture remains limited to the page target and same-process frames.

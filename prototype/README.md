# Tether runtime guide

<p align="center"><img src="../assets/logo.png" alt="Tether" width="160"></p>

[简体中文](README.zh-CN.md) · [Project overview](../README.md) · [Installation](../docs/INSTALL.md) · [Internationalization](../docs/I18N.md) · [Verification](VERIFICATION.md)

`prototype/` is a historical directory name retained for path compatibility. It contains the current runtime source: the browser extension, Broker, Native Messaging host, MCP server, Node and Python SDKs, and setup/build scripts. The public installation path is documented in the [installation guide](../docs/INSTALL.md).

## Runtime and protocol

The data path is an existing Chrome browser → MV3 extension → Native Messaging → local TLS WebSocket Broker → Node/Python SDK or stdio MCP. The Broker defaults to loopback. A client can create a task tab group or explicitly attach to one existing HTTP(S) tab. The internal Native Messaging identifier remains `com.freebird.browser_bridge` for compatibility.

The runtime provides browser, support, and business RPC methods; use `capabilities({})` to inspect the current set. Browser methods include `requestSession`, `approvalStatus`, `listTabs`, `createTab`, `closeTab`, `release`, `snapshot`, `html`, `locate`, `fill`, `click`, `navigate`, `availableTabs`, and `network`. Support methods are `diagnose`, `wait`, `assert`, `records`, `trace`, and `preset`; business methods include `uploadStart`, `uploadChunk`, `uploadFinish`, `uploadDrop`, `downloadStart`, `downloadRead`, `downloadDrop`, `dialog`, `popupCandidates`, and `adoptPopup`. `snapshot` returns a compact accessibility tree with `[ref=eN]` element references; `html` reads an immutable snapshot of the complete main-document HTML in bounded pages; `locate` lists matches with verified unique selectors; `fill`/`click` accept `ref` or `selector`, resolve it to exactly one element before acting, and otherwise refuse with `sideEffect:"none"` and candidates. Policy rules treat read methods such as `snapshot`, `html`, and `locate` as `observe`. Write requests use a session-local increasing positive integer `seq`; duplicate identical requests return their prior result, while conflicting reuse is rejected. A timeout is indeterminate, so SDKs do not automatically replay writes.

Use the default `snapshot` text tree for page content and `view:"layout"` for viewport controls and positions in text. Both accept `match` with alternatives. If the host and model can handle images and the page may be shared, `view:"vision"` includes a viewport screenshot. Set `TETHER_MCP_IMAGES=off` in a text-only MCP process. See the [browser guide](../skills/tether-browser/references/browser.md).

Use `snapshot` as the default page read. For complete markup or structure the accessibility tree cannot show, call `html({sessionId,pageId,offset?,maxChars?,captureId?})`; pages default to 16,000 characters and are capped at 30,000. The first request starts a browser-side immutable capture of `<!doctype>` plus `document.documentElement.outerHTML`, limited to 8 Mi UTF-16 code units. Continue with the returned `captureId` and `nextOffset` until it is `null`. Captures expire after 60 seconds and are invalidated by main-frame navigation; an expired capture returns `html_capture_expired`. HTML covers only the main document, not iframe documents or shadow DOM, and it does not mirror live form-control values into attributes. Markup may contain scripts or hidden tokens, so treat it as page data and avoid logging or exposing it unnecessarily. Use `outline` for very large pages and expand a region with `scopeRef`; use HTML when the tree is truncated or omits needed attributes/layout context instead of repeating the same brief snapshot request.

The extension and authorization state machine are Tether code. Dependencies include the public in-process transport from `playwright-core`, the official MCP SDK, `ws`, and `zod`; Python uses `websockets` and `cryptography`. Protocol validation uses zod and explicit checks.

## Build and run from a checkout

Use Node.js 22+ and Python 3.10+. Run setup from this directory; configuration, certificates, credentials, and generated executables belong in the local runtime directory and should not be committed.

```powershell
npm install --package-lock=false
python -m pip install -r python/requirements.txt
python scripts/setup.py
npm run build
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/launchers.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/register.ps1
```

The repository intentionally has no lockfile; use `npm install` (or `npm install --package-lock=false`) so npm resolves dependencies using the configured registry/mirror. Keep the installer, runtime, extension and sandbox versions aligned using the [release conventions](../docs/DEVELOPMENT.md).

Load `extension/` as an unpacked extension in the existing browser. Select the directory containing `manifest.json`; each setup generates its own extension identity. To run a locally built Broker, use the generated executable in the local runtime directory. The fixture page can be started with `node scripts/fixture.mjs`.

The preferred install and agent configuration flow is the repository-root Tether CLI in the [installation guide](../docs/INSTALL.md). Loading the extension enables its default `auto` Broker management. MCP and Native Host can start the Broker for the same runtime; shared runtime mode `off` prevents MCP from starting it again. Lifecycle probes and retries are described in the [v1.0.0 release notes](../docs/RELEASE-v1.0.0.md).

## Task group names and existing tabs

`requestSession({mode:"newGroup",url:"https://example.com",groupName:"Research"})` names the task group when the extension’s “Custom group names” switch is on. Names accept 1–80 characters, exclude control characters, and trim surrounding whitespace; the default name is used when naming is off or no name is supplied. A name does not grant access to another group with the same title.

To use an existing page, call `availableTabs({})`, then `requestSession({mode:"attachExisting",tabId})`. Auto-approval and “Direct tab takeover” must both be on for immediate access; otherwise approve the pending request in the extension. Policy `ask` always requires approval. Turning off direct attachment also disables `availableTabs`. Both new switches default to on and persist locally. They affect subsequent requests or task-group creation, while existing sessions retain their grants.

Existing tabs keep their URL, group, and title; release leaves them open. A supplied `groupName` applies only to Tether-created task groups, including a separate task group created later by `createTab` in an attached session.

## Reload a development extension

In the full profile, call `reload_extension({extensionId})` for an [opted-in development extension](../skills/tether-browser/references/browser.md#extension-reload). Only the target ID is required. This operation is independent of page sessions. Tether waits for a new worker to respond and returns the ID and version.

## SDK use

The Node SDK is exported from `dist/client.js`:

```js
import { BridgeClient, loadConfig } from './dist/client.js';

const client = new BridgeClient(await loadConfig('<runtime>/.local/script.json'));
try {
  console.log(await client.capabilities());
} finally {
  client.close();
}
```

Keep one client instance for the session and call `close()` when finished. `examples/client.ts` demonstrates importing the source module. The Python entry point is `python/client.py`; set `BB_CLIENT_CONFIG` to the runtime's Python configuration, then use `BridgeClient.from_env()`, `call(method, params)`, and `close()`. Python calls are synchronous and sequential; do not share one client instance across threads.

For an MCP client using `mcpServers`, replace the placeholder with the absolute path to the installed launcher:

```json
{
  "mcpServers": {
    "tether": {
      "command": "<runtime>/.local/mcp.exe"
    }
  }
}
```

## Authorization and boundaries

Each connection has its own instance ID (`<identity>#<id>`). Policy matches the credential identity. A script with the same credential and the `sessionId` can continue an automatically approved session. Manual grants stay on the original connection. Serialize writes across the session and use the `nextSeq` from `listTabs({sessionId})` when switching writers. See the [local upload example](../skills/tether-browser/references/sdk.md#files-dialogs-and-popups).

Closing a helper leaves the original session active. Disconnecting the original client, calling `release` or revoking the session in the extension ends access. Session cleanup leaves existing pages open. Only pages created in the session can be closed through it. Turning off automatic approval affects future requests.

Keep TLS and certificate pin checks enabled. The Native Host role accepts loopback connections only. The extension blocks its own network connections; page navigation intentionally communicates with requested websites. These controls do not establish that the whole browser profile has zero external traffic or isolate other processes running as the same user. See the dated [verification summary](VERIFICATION.md) for tested flows and limits.

## Support and business methods

`diagnose({})` reports Broker, Native Host, browser, and policy state. `wait` polls a condition and `assert` retries within the same timeout; both take `{sessionId,pageId,condition,value,timeoutMs?}`. Conditions are `text`, exact `url`, `visible`, `hidden`, and completed `request`; `text` searches for a substring in the visible text represented by `snapshot.tree`, not the full HTML. Timeout defaults to 5000 ms and is capped at 15000 ms. For example, `wait({sessionId,pageId,condition:"text",value:"Saved",timeoutMs:3000})` returns `passed` and `elapsedMs`.

`records({op:"list"|"export"|"clear"})` reads this authenticated client identity's in-memory operational metadata (maximum 200 rows). Export returns JSON text; records omit URLs, page content, selectors, and values. Entries are isolated by credential identity across connections and are cleared when Broker restarts. The CLI `tether records --runtime PATH --output PATH` exports using the configured agent identity.

File operations are page-scoped and use increasing `seq` values. Upload through `uploadStart({sessionId,pageId,seq,files:[{name,mimeType?,size}]})`, send ordered base64 chunks with `uploadChunk({sessionId,pageId,seq,uploadId,fileIndex,offset,data})`, then call `uploadFinish({sessionId,pageId,seq,uploadId,selector})` for a unique file input. Regular uploads allow up to 8 files at 16 MiB each and 32 MiB total.

`downloadStart({sessionId,pageId,seq,url})` performs a same-origin GET in the page and `downloadRead({sessionId,pageId,seq,downloadId,offset})` returns base64 chunks; this is not arbitrary browser download capture. Downloads are limited to 16 MiB. Use `downloadDrop` or `uploadDrop` to discard a transfer.

Directory uploads use `files:[{name,relativePath,size,mimeType?}]` with paths such as `root/sub/file.txt` and `name:"file.txt"`. Pass `mode:"directory"` and `selector` to `uploadFinish`. The unique enabled directory input may be hidden. Directory uploads allow 128 files, 512 characters per relative path, 16 MiB per file and 32 MiB total. Symbolic links are rejected by the Node helper.

For a single `image/*` file, `mode:"paste"` dispatches a synthetic paste to `selector` or, when omitted, the focused element or document body. The default `mode:"file"` retains regular upload behavior. The event bubbles to document and window and exposes `clipboardData.files` and `items` without changing the system clipboard. `isTrusted` is false and `defaultPrevented` only indicates cancellation. Verify that the application received the image.

`dialog({sessionId,pageId,seq,action:"list"})` lists pending JavaScript dialogs; use `action:"accept"|"dismiss"` with `dialogId` (and optional `promptText`). Popup discovery and adoption are explicit: first request `popupCandidates({sessionId})`, then adopt a selected candidate with `adoptPopup({sessionId,seq,openerPageId,tabId})`. Neither method grants popup access implicitly. `trace` resumes tasks. `preset` exports parameterized scripts or replays them by taskId. Legacy hand-written presets retain literal values. See [Playwright and recovery](../skills/tether-browser/references/playwright.md). `network` with `op:"http"` returns captured requests and responses as `.http` text. The separate design in [REPLAY-DESIGN](../docs/REPLAY-DESIGN.md) is not this API.

## Troubleshooting

The popup displays Broker connection state and a recovery hint. Check that the extension and runtime use matching configuration, certificates, and pin; keep the browser extension and runtime upgraded together. See [installation verification](../docs/INSTALL-VERIFICATION.md) and [v3.10.0 release notes](../docs/RELEASE-v3.10.0.md) for version-specific results.

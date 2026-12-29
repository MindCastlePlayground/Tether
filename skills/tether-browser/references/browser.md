# Tether browser access

[简体中文](browser.zh-CN.md) · [Tether](../SKILL.md)

## Locate and connect

Use Tether MCP on the configured browser. Discover methods by name because host prefixes vary. Check `capabilities({})` for `browserConnected`, `available`, `snapshotViews` and `policy`. The compact profile omits tools including `html`, `createTab`, `dialog`, `network` and `reload_extension`. Use the methods actually exposed by the host.

If setup is missing, check [installation](install.md) and the installed skill's `installation.json` for `runtime`, `mcpCommand` and `configFile`. For connection issues, see [setup](setup.md). MCP can start Broker on demand. If the user wants it stopped, keep to offline checks and use `BB_BROKER_AUTOSTART=0` for the launcher. [SDK examples](sdk.md) cover hosts without MCP and user-requested code.

## Acquire the intended page

1. Use `newGroup` for a new task. Call `requestSession({mode:"newGroup",url:"https://..."})` with the user's target URL; omit `url` only when a blank task page is useful.
2. For an existing tab, match title and URL from `availableTabs({})` and use `requestSession({mode:"attachExisting",tabId})`. If discovery is disabled or there are several plausible tabs, use `requestSession({mode:"attachExisting"})` for manual selection. Confirm the granted page before entering data.
3. For `status:"approved"`, use the returned `sessionId`, `taskId` and `pages[0].pageId` directly. A browser's numeric `tabId` cannot replace the granted `pageId`.
4. When the result is `pending`, tell the user to open Tether's toolbar popup and approve/choose the tab, then poll `approvalStatus({pendingId})` with a bounded wait appropriate to the task. Requests expire after 120 seconds. A denial ends the request; do not bypass it by silently requesting again. On expiry, renew only if the user still wants access.

Automatic approval is enabled by default: authenticated clients can create task groups and attach to a specified existing HTTP(S) tab. With the auto-approval master switch off, `availableTabs` is forbidden and an existing page must be selected in the popup. The switch is persisted in `chrome.storage.local` and keeps its value across extension background reloads. Turning it off does not revoke an active session; the popup can revoke sessions separately. Public MCP/SDK methods cannot approve requests or change that policy.

Pass `groupName` to `requestSession` to name task groups (1–80 characters, no control characters; surrounding whitespace is trimmed). With “Custom group names” enabled in the extension, newly created task groups use that name; otherwise they use the default name. Existing user groups keep their names. Turning off “Direct tab takeover” requires manual approval and disables `availableTabs`; the auto-approval master switch and policy `ask` still apply. Both switches default to on and persist locally; changes apply to subsequent requests or new task groups.

## Read the relevant part of the page

In the examples, `page` stands for `{sessionId,pageId}`. Include both IDs in page reads even when an example shows only the filter.

- `snapshot(page)` returns a compact accessibility tree with refs. Use `refs:false` only for text or semantic locators. For a region, pass either a known selector as `scope` or an observed ref as `scopeRef`. On unfamiliar pages, use `outline:true` to find a region first.
- A filtered, folded or truncated tree may omit rows. Narrow by a record identifier, then inspect the surrounding row. For a list total, use the site's count or verify pagination and coverage. Report any partial coverage.
- A repeated snapshot or automatic `after` may return `unchanged:true` with an empty tree, or `delta:true` with changed lines. Apply the delta to the last matching view, replacing `removed` lines starting at the one-based `line`. If the baseline is missing, take a text snapshot with `diff:false`.
- Use `html` for missing markup or attributes. It captures the main document, including hidden data, and excludes iframe documents, shadow roots and changes to live values absent from markup. Keep captures private. For paging and expiry see [HTML reads](sdk.md#page-reading).

### Viewport and images

For text-only spatial context use `snapshot({sessionId,pageId,view:"layout"})`. It lists a limited set of controls in the current main-document viewport with refs, names, positions and states. This helps distinguish repeated or poorly named controls. Coordinates are CSS pixels; act using refs and check the state before and after actions on dynamic pages. Text alone cannot identify unlabeled canvas imagery; do not guess. Each `box` is [left, top, width, height] relative to the viewport. `centerCovered` flags an obscured center. Treat `markers` as CSS class hints, and verify changes before relying on them.

Use `view:"vision"` for the same control list plus a current viewport MCP JPEG image block only when the host supports images, the model can see them, and the image is needed and permitted to be sent. The viewport may contain private information. Check `capabilities({}).snapshotViews` for available formats; this does not establish model vision support. If either end is unsupported or uncertain, use text or layout. Set `TETHER_MCP_IMAGES=off` in the MCP process environment to hide and disable vision.

Only an explicit image request samples the approved tab’s viewport. The extension discards a small preview to reduce stale captures, then takes a fresh image and scales it locally to at most 1,280 pixels along its longest edge. It returns one image. Visuals and controls can still differ during scrolling, animation or asynchronous updates. Capture waits at most six seconds. On timeout the tool reports `image_timeout` with no image. When the original document, viewport and read permission still hold, the response may include controls sampled before capture. Refresh them with `layout` or `locate` before acting. Keep background tabs inactive.

The default `view:"text"` keeps the existing tree. Use `match` on text or layout for a literal or up to eight alternatives such as `match:["Sort","Next"]`. A pipe matches literally. Layout filters by name before keeping up to 64 controls, favoring named, unobscured controls with explicit state. For layout, `maxChars` budgets the JSON control list before ref shortening. Only complete controls are returned. Narrow the filter when `truncated:true`. Vision shares the entire viewport. Pass only `sessionId`, `pageId` and `view` for vision. Neither viewport view updates the text diff or automatic observation cache.

### Identify a single target

Use `locate({...page,role:"button",name:"Save",exact:true})` for nested text or repeated buttons. Inspect `count`, `shown`, `truncated` and candidate context. If several rows offer “Save”, scope the search to the intended row with `scopeRef`. For a reusable selector, check `selectorUnique` in the full result. A ref points to a node. A list can reuse the same node for a different record.

Use `locate({name:"Next",quick:true})` for a target outside the viewport or a button with just an icon and accessible name. Use `terms:["Blue","Thick","120"]` for similar choices. All terms must occur in one label in any order. Use up to eight terms and optionally a `scopeRef`. Do not combine terms with `text`, `role`, `name`, `selector`, `ref` or `exact:true`.

Use `locate({text:"42",exact:true,quick:true})` for a short caption. Accessible names can be longer than button text. When more than ten matches exist, name and text searches prioritize complete matches. A nested title or image repeating the same control label is grouped with its owner. Independently actionable descendants and same-name siblings retain separate refs. Check the actual labels and positions to resolve ambiguity. During navigation from a new blank tab, a read waits up to three seconds and checks permission for the committed URL. For `page_not_ready`, check whether the page is still loading.

For quick reads use `locate({quick:true,...})` to skip selector generation, context and actionable ancestors. With `details:true`, HTTP(S) anchors also expose `linkOrigin` without a query. Text, URL and visibility waits allow a newly created tab to leave its initial blank page within the timeout. Visibility checks cover all matches.

Use `locate({details:true,...})` for the bounding rectangle and state attributes of the target and up to three parents, starting at the target. Compare these before and after an action. Class names alone do not prove selection. `inViewport` reports geometric overlap with the local frame viewport. It does not test occlusion. Compact snapshots omit URL lines longer than 256 characters. For a complete link use `snapshot({scopeRef:ref,compact:false,...})`. To avoid foreground popups, verify the HTTP(S) destination and pass it to `createTab`. Direct and replayed interactions do not activate tabs, but a site can open its own active tab.

## Act and check the result

Pass exactly one of `ref` and `selector` to each element action. Prefer a current ref. Use targeted `press` with `key:"Enter"` to submit a search and `hover` to open a flyout. Check the resulting page or menu before choosing the next action. See [batching and recording](playwright.md) for known steps.

Use one writer per session. Serialize writes across tabs, starting with `seq:1` and advancing even after errors. Each dialog call and file chunk takes its own sequence number. For example, after a fill at 1 and a click at 2, a read-only `wait` leaves 3 for `release` if no other writes were sent.

After a compact text snapshot without `outline:true` or `depth`, MCP automatically reads the same area after an element action. Layout and vision leave the previous text baseline intact. If the result appears elsewhere, pass `observe:{match:["Saved","Error"]}` or scope the observation with `scope` or `scopeRef`.

For a state-only click use `observe:"target"`. This skips `after.tree` for that call. With a separate verification step, `observe:false` skips both feedback and the tree.

After clicking, check `feedback.semantic` for explicit state. Depth 0, 1 and 2 refer to the target, parent and grandparent. `feedback.styles` supplies hints only. Its `classDelta` counts changes in the number of classes and cannot establish selection. Same-document URL changes can retain feedback on the original node. When observing, `after.navigated` includes URL changes and `after.documentChanged` indicates document replacement. A replaced node, restricted observation, timeout or `observe:false` can leave feedback absent. Verify asynchronous results using `wait` or `locate({ref,quick:true,details:true})` without clicking again.

For a delayed result use `wait({...page,condition:"text",value:"Saved",timeoutMs:3000})` or `assert`. Choose a signal specific to the action and absent beforehand. Both retry up to the timeout (default 5 s, maximum 15 s). Use `timeoutMs:0` for one check. Text uses a case-sensitive substring before truncation. URL matches exactly. See [conditions](sdk.md#conditions-and-diagnostic-export) for visibility and request checks.

### Recover without repeating a write

Parse the JSON in MCP text content. Check `isError`, `code`, `error` and any `passed` flag. An action can succeed while its observation fails.

| Evidence | Next step |
| --- | --- |
| `ref_stale`, missing or ambiguous target | Read the changed area and identify the intended record again. For a direct action refused with `sideEffect:"none"`, use a fresh target and the next `seq`. |
| `observed:false`, `observationError` or `condition_timeout` | Verify the affected record, URL or new tab with a separate read. A failed check says nothing about a preceding write. |
| Timeout, disconnect, `sideEffect:"possible"` or `outcome_unknown` | Inspect the destination or activity history. For a pending task, [resume from the checkpoint](playwright.md#recover-after-context-loss). Never repeat a write as a probe. |
| `not_authorized` or `page_forbidden` | Stop acting on that page. Check the grant and respect revocation. Reacquire only if access is still wanted. |
| `debugger_busy`, `policy_denied` or `policy_invalid` | Report the specific conflict or blocked action. Leave other debuggers and security settings intact. See [setup](setup.md). |

### Obstructions and human verification

If a control center is covered, `layout`, `vision` and `locate` can return `centerCovered:true` and `coveredBy`. The latter describes a dialog, frame, fixed layer or other obstruction and can include a short label or explicitly associated heading for a dialog, frame or full-screen fixed overlay. It does not read the contents of a covering frame. Check the obstruction first. Leave human verification to the user and avoid clicking controls behind it.

When a modal dialog, frame or full-screen fixed overlay persistently covers the center and four inset corner samples of the visible control, a direct click returns `target_obscured` and `sideEffect:"none"` before recording a write or dispatching input. Locate the target again after the page changes. Other obstructions remain subject to Playwright hit checks. Verify an `outcome_unknown` result before taking further action and never automatically replay the write.

If a person needs to sign in, confirm a passkey or clear a challenge, tell them which tab and step need attention. Leave that tab untouched. After they finish, check the resulting URL and a fresh page signal, such as the expected account menu. Preserve any edits and continue only the remaining work.

## Tabs, dialogs and files

- If a link opened a new tab, check `listTabs({sessionId})` before clicking again. For an ungranted popup, match both its opener and destination in `popupCandidates({sessionId})`. Use `adoptPopup({sessionId,seq,openerPageId,tabId})` and keep the returned `pageId` and `taskId`. Reuse the session's sequence across both pages.
- For a JavaScript dialog, use `dialog({...page,seq,action:"list"})` even while a click is pending. Each call needs a new `seq`. Inspect the message and resolve only the intended `dialogId` with `accept` or `dismiss`. Unhandled dialogs expire after 15 seconds. Verify the original action.
- File inputs accept up to 8 files, 16 MiB each and 32 MiB total. Downloads are same-origin GETs up to 16 MiB. See [transfer calls](sdk.md#files-dialogs-and-popups) for chunking, frames and limits.

## Method arguments

| Method | Arguments | Purpose |
| --- | --- | --- |
| `capabilities` | `{}` | Check bridge readiness and supported methods |
| `availableTabs` | `{}` | Discover existing HTTP(S) tabs if automatic access is enabled |
| `requestSession` | `{mode,url?,tabId?,groupName?,goal?,rules?,next?}` | Request `newGroup` or `attachExisting` |
| `approvalStatus` | `{pendingId}` | Obtain approval status and authorized IDs |
| `listTabs` | `{sessionId}` | Obtain current authorized `pages` |
| `network` | `{sessionId,pageId,op,requestId?,url?,type?,offset?,limit?,maxChars?}` | `start`/`list`/`detail`/`body`/`stop`/`clear`, or `http` for captured requests and responses as `.http` text; see [SDK usage](sdk.md) |
| `snapshot` | `{sessionId,pageId,view?,scope?,scopeRef?,outline?,depth?,maxChars?,compact?,match?,refs?,diff?}` | Accessibility tree or outline; scope fields are mutually exclusive |
| `html` | `{sessionId,pageId,offset?,maxChars?,captureId?}` | Read a paged immutable capture of main-document HTML |
| `locate` | `{sessionId,pageId,text?,role?,name?,terms?,exact?,details?,quick?,selector?,ref?,scope?,scopeRef?}` | Candidates with count/shown/truncated and context; scope fields are mutually exclusive |
| `fill` | `{sessionId,pageId,seq,ref?,selector?,value,input?,next?,observe?}` | Fill a field; optional bounded observation |
| `press` | `{sessionId,pageId,seq,ref?,selector?,key,next?,timing?,observe?}` | Press a named key such as Enter, Escape, Tab or an arrow. Requires click and fill. |
| `hover` | `{sessionId,pageId,seq,ref?,selector?,next?,timing?,observe?}` | Hover without clicking. Requires click. |
| `click` | `{sessionId,pageId,seq,ref?,selector?,next?,timing?,observe?}` | Click an element; optional bounded observation |
| `navigate` | `{sessionId,pageId,seq,url}` | Navigate the authorized page to HTTP(S) |
| `createTab` | `{sessionId,seq,url?}` | Add a task page; returns `pageId` |
| `closeTab` | `{sessionId,pageId,seq}` | Close a page created by this session |
| `reload_extension` | `{extensionId}` | Reload an opted-in extension on explicit request; full profile only |
| `release` | `{sessionId,seq}` | End authorization without closing retained pages |

## Extension reload

In normal mode, use `reload_extension({extensionId})` only for an explicit user request and a target that has opted in. Use the 32-character lowercase Chrome extension ID (letters a–p). No `sessionId`, `pageId` or `seq` is needed. Reloading does not refresh web pages.

Enable the helper only in development builds. Copy `tether-reload.js` from the installed Tether extension directory beside the target's background script. This installed file is already bound to that Tether installation's ID. Add `import './tether-reload.js'` at the top level of a module MV3 service worker, or `importScripts('./tether-reload.js')` for a classic worker. If the manifest already defines `externally_connectable`, keep its rules and add the local Tether ID to `ids`. If copying the source template instead, replace `YOUR_TETHER_ID` with the actual Tether ID. The helper accepts only the specified Tether installation. Manually reload the target once on the browser's extension management page to activate it.

Success returns `{extensionId,reloaded:true,version}`. `extension_unavailable` covers a target that is not integrated, disabled or missing. `extension_reload_unconfirmed` means the acknowledgement was missing or the new worker did not respond in time, so inspect the target before retrying. `extension_self_reload` rejects reloading Tether itself. The independent Messenger sandbox's same-named tool also supports enabled extra unpacked extensions without integration.

## Finish or recover

Close unneeded session-created pages before `release({sessionId,seq})`. Keep user tabs and pages containing results or unresolved work open. Release on failure too. Verify the release response and report any uncertainty. Close only connections owned by this task.

For handoff across connections, stop writing and release the first grant. Share the tab title, safe URL, browser `tabId` if known, verified changes and remaining goal. The next connection needs its own `attachExisting` approval and fresh refs. Session IDs, approvals and sequence counters belong to the original connection.

## Execute scripts

`execute({sessionId,pageId,seq,mode,code,timeoutMs?})` runs an async JavaScript function body on one granted page. Use `return` to send a JSON value back or omit it to return `null`. The script uses the next write `seq`. Check for `error` before using `value`. On failure or timeout, verify the page state before retrying, since earlier steps may already have run.

The runtime owner grants a specific client and origin with a policy rule such as:

```sh
tether policy add --effect allow --actions execute --client codex --origin https://app.example.com
```

- `mode:"playwright"` exposes `page` and `ref(id)` for Tether snapshot refs. Use `locator`, `getByRole`, `getByLabel`, `getByText` and `nth` to select elements, then `click`, `fill`, `press`, `hover`, `check`, `uncheck`, `selectOption` (by value), `scrollIntoViewIfNeeded`, `waitFor` (visible), `isVisible`, `count`, `innerText`, `inputValue` or `getAttribute`. The `page` also exposes `url()`, `title()`, `ariaSnapshot()` and same-origin `goto(url)`. Await every operation. Existing action permissions apply to individual operations. The script has no Node or file-system API.
- `mode:"javascript"` exposes `document`, `window` and browser APIs in an isolated world in the main frame. It shares the DOM and the page's web permissions. It requires observe, click, fill and navigate permission for the page. After a timeout, browser work already started by the script may continue.

Both modes default to 8 seconds (maximum 15), with limits of 16,000 code characters and 30,000 serialized result characters.

```javascript
// playwright: click, wait for the result, and return just the needed text
await page.getByRole("button", { name: "Save" }).click();
await page.getByText("Saved").waitFor();
return { message: await page.getByText("Saved").innerText() };
```

```javascript
// javascript: extract one column from the current table
return Array.from(document.querySelectorAll("tbody tr td:first-child"), cell => cell.textContent.trim());
```

## Diagnostics and legacy presets

Use `diagnose({})` to check Broker, Native Host, browser and policy status. For request failures, start [network capture](sdk.md#network-inspection) before the authorized action, filter the list by URL and inspect only relevant request IDs. Stop capture when done. Omit credentials and private payloads from reports.

- `records({op:"list"|"export"|"clear"})` handles up to 200 in-memory operational metadata rows for the authenticated client identity. Records omit URLs, page content, selectors and values; identities are isolated across connections, and Broker restart clears the journal. CLI export uses the configured agent identity: `tether records --runtime PATH --output PATH`.
- `trace({op?:"list"|"export"|"clear",offset?,limit?})` manages the last 100 in-memory entries per identity. Recorded fills use parameter names. Clearing this history leaves saved tasks intact.
- `preset({op:"save"|"get"|"list"|"delete"|"export"|"run",id?,title?,steps?,sessionId?,pageId?,seq?})` stores steps (`save`), reads them back, compiles a saved preset to a Playwright script (`export`), or runs that preset on an authorized page (`run`, from `seq`). A step is `navigate` (`url`), `click` or `fill` (`selector`, or `role` and `name`; `fill` includes `value`), or `check` (`condition`, `expect`, and `selector` for `visible`/`hidden`). Values are stored and written into the script as given. `export` returns JavaScript that imports `playwright`. `run` returns `results`, `stopped` and `nextSeq`, and stops on the first refused, uncertain or failed step. Presets stay in Broker memory for the client identity until `delete` or Broker restart. The separate design in `<checkout>/docs/REPLAY-DESIGN.md` is not this API.

Set `timing:true` on click, hover or press for diagnostics. `timing.brokerMs` includes queueing, policy and task recording. Each entry in `timing.stages` gives elapsed `ms` and the number of browser commands dispatched in that stage. `timing.pointer.scroll` and `mouse` are offsets from the start of input to the first scroll check and first mouse command, when present. `quads` marks the first element geometry query. `scrollEnd`, `quadsEnd` and `mouseEnd` give offsets to the last successful response of each kind. Commands can overlap. Keep these offsets separate from stage durations. Measure client latency separately. For recognized Playwright pointer checks, `stateChecks` and `stateMs` give the number and combined duration of browser state checks within input. These include protocol latency. The counters contain no page text or command arguments.

For direct clicks and hovers, the Playwright 1.64 adapter allows a layout sample after 64 ms when an animation frame is late and neither the target nor its ancestors have active animations. Playwright still compares successive bounding boxes and checks visibility and hit targets. This does not activate the tab. Unrecognized Playwright calls keep their native scheduling.

Sessions allow up to 10 task pages. The wire message limit is 512 KiB. See [setup](setup.md) for certificate renewal and [SDK usage](sdk.md) for transport limits.

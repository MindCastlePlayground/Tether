# Reusable Playwright scripts in Tether

[简体中文](playwright.zh-CN.md) · [Tether](../SKILL.md)

Tether MCP lists all 34 tools by default. For short contexts set `BB_MCP_PROFILE=compact` on the MCP process and reconnect to list 18 browser task tools. Authorization rules stay the same.

## Explore once

The examples show MCP calls in JavaScript notation. Use the site’s actual labels and a verified entry URL. Start on the target page.

```js
const grant = await requestSession({
  mode: "newGroup", url, goal: "Read order status",
  rules: "Query once. Do not edit.", next: "Find the order form"
})
// After approval, use the approved grant, including when it came from approvalStatus.
const { sessionId, taskId } = grant
const page = { sessionId, pageId: grant.pages[0].pageId }
const view = await snapshot({ ...page, scope: "form", refs: false })
```

MCP snapshots default to 1,600 characters and fold repeated rows. Use `match` to search before folding, `diff:false` to refresh or `compact:false` for the full view up to the configured limit. A repeated view may return `unchanged`. For `delta:true`, replace `removed` lines starting at the one-based `line` with `tree`. A compact view enables automatic observation after ordinary actions. Scope refs to the current page and connection.

For uncertain steps use `fill({...page,seq,ref,value,input:"order"})` and `click({...page,seq,ref,next})` with increasing sequence numbers. Tether records verified role/name, unique CSS or exact short clickable text locators before acting. Use `locate` to inspect `portable`. Unnamed fields receive names such as `field1`. Use `{op:"press",label:"Search",key:"Enter"}` to submit or `{op:"hover",text:"Categories"}` to hover. Press requires both click and fill. For a known sequence, batch the steps instead of performing them twice.

```js
const steps = [
  { op: "fill", label: "Order", input: "order" },
  { op: "click", role: "button", name: "Search" },
  { op: "wait", text: "Delivered" },
  { op: "read", selector: "output", as: "status" }
]
const result = await execute({
  ...page, seq: 1, steps, inputs: { order: "A137" }, next: "Verify status"
})
```

Use one target per step, either exact role and name, label, text, or CSS. `wait` supports `hidden:true` or partial text with `contains:true`. Check `error`, `data.status`, `truncated` and `more`. A batch uses one seq. Each step checks the authorized page, origin and required click, fill or observe permission. Explicit execute denials apply. The [raw script modes](browser.md#execute-scripts) require explicit permission.

## Export and replay

- Use `preset({op:"get",taskId})` to inspect the recorded steps when needed. Use `preset({op:"export",taskId})` to write a module under `scripts/<client-config>/` beside the MCP client configuration. The global `scriptsDir` setting replaces the parent `scripts` directory. The response includes `file` and parameter names. Request `inline:true` only to retrieve source. SDK exports return source directly.
- Copy the module as `order.mjs` to a project with Playwright and Chromium installed. The CLI reads `TETHER_URL` and `TETHER_INPUT_order` from its environment. Run `node order.mjs` for a fresh context. For authenticated pages pass your own Playwright Page, already at the same site and starting state.

```js
import { run } from "./order.mjs"
const result = await run(page, { order: "B205" })
```

- Inside Tether, use `preset({op:"run",taskId,sessionId,pageId,seq,inputs:{order:"B205"}})` on a prepared, authorized page. It returns a taskId for that run.
- Each recording covers one page and origin and up to 64 steps. The export includes portable fills, clicks, key presses, hovers, waits and reads. Explicit navigation, raw code, unsupported checks or unresolved targets can mark a task `notPortable`. Start a fresh task on the desired page if needed. Separate tabs, uploads and dialogs need their own handling. Review site-specific preconditions before replay.

## Recover after context loss

1. Find the ID with `trace({op:"tasks",offset:0})` if needed. Use `trace({op:"resume",taskId})` for goal, rules, progress, last steps, next action and sequence. Include changed `goal`, `rules` or `next` to replace them. Each note supports 400 characters.
2. For `needsBinding`, authorize the original tab again. Confirm it is at the expected state, then use `trace({op:"resume",taskId,sessionId,pageId})` with its fresh IDs. The checkpoint carries no browser access.
3. For `pendingWrite`, inspect the outcome using reads. If established, pass `outcome:"applied"` or `"not_applied"` to resume. Leave uncertain outcomes pending. Do not reissue the original batch.
4. With `remaining` or `more`, send `execute({sessionId,pageId,seq:nextSeq,continue:true,inputs})` with the needed inputs. Each read returns up to 600 characters. Batches pause between steps at the time or output limit. Use `trace({op:"discard",taskId})` to abandon a known unfinished batch. Release the grant after verification.

The Broker stores per-identity checkpoints under `tasks/` beside its configuration. They retain notes, origin and parameterized steps across restarts. Keep sensitive data out of notes, selectors and expected text. Fill arguments, browser grants, cookies and read results are excluded. Legacy manually saved presets can contain literal values.

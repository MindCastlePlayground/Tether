# Reusable Playwright scripts in Tether

[简体中文](playwright.zh-CN.md) · [Tether](../SKILL.md)

Tether MCP lists all 35 tools by default. For short contexts set `BB_MCP_PROFILE=compact` on the MCP process and reconnect to list 18 browser task tools. Authorization rules stay the same. `reload_extension` is available only in the full profile.

## Explore once

The examples use JavaScript notation for MCP calls with parsed results. Start on the verified entry URL. Replace the example labels and selector with what the site exposes.

```js
const request = await requestSession({
  mode: "newGroup", url, goal: "Read order status",
  rules: "Query once. Do not edit.", next: "Find the order form"
})
```

Use the approved response as `grant`. If pending, ask for popup approval and poll `approvalStatus({pendingId:request.pendingId})` within the 120-second window. Stop on denial or expiry.

```js
const { sessionId, taskId } = grant
const page = { sessionId, pageId: grant.pages[0].pageId }
const view = await snapshot({ ...page, match: ["Order", "Search"] })
```

MCP text snapshots default to 1,600 characters. `match` searches before repeated rows are folded. See [page reads](browser.md#read-the-relevant-part-of-the-page) for diffs, scopes and truncation.

Choose **one** path for the current steps.

- **Explore** when the next action depends on the page. Use the observed field ref in `fill({...page,seq,ref,value,input:"order"})`. Check the result, then use the button's own ref for `click` or target the field with `press` and `key:"Enter"`. Advance `seq` for each write. Verify the matching order.
- **Batch** when the controls and result region are already known. Run the sequence once. End the batch before a choice that depends on its output. The example assumes a single hidden `output` that becomes visible with the order ID and status only when the query completes.

```js
const steps = [
  { op: "fill", label: "Order", input: "order" },
  { op: "click", role: "button", name: "Search" },
  { op: "wait", selector: "output" },
  { op: "read", selector: "output", as: "status" }
]
const result = await execute({
  ...page, seq: 1, steps, inputs: { order: "A137" }, next: "Verify status"
})
```

Here `seq:1` assumes no previous writes. Use one locator per step, either exact role and name, label, text or CSS. A batch uses one sequence number. `press` needs both click and fill permissions. Each step checks the page, origin and required permissions. Explicit execute denials apply. [Raw scripts](browser.md#execute-scripts) require explicit execute permission.

Check `error`, `failedStep`, `completed` and `pendingWrite` before continuing. Keep partial `data` across `more` responses. Verify that `data.status` identifies A137 and includes its actual status. Check `truncated` for incomplete fields. If the result region was already visible, use a signal specific to the new query instead of waiting for visibility.

Tether automatically records portable `fill`, `click`, `press` and `hover` actions on the task page. Inspect `portable` with full `locate` results. Name inputs for reuse. Unnamed fields get names such as `field1`. A verified wait for text or selector visibility can be recorded too. A successful URL or request check can mark a task `notPortable`.

## Export and replay

- Before replay, inspect the origin, steps and parameters with `preset({op:"get",taskId})`. Replay repeats recorded writes, so check that the current task authorizes them. Use `preset({op:"export",taskId})` to write a module under `scripts/<client-config>/` beside the MCP client configuration. The global `scriptsDir` setting replaces the parent `scripts` directory. The response includes `file` and parameter names. Request `inline:true` only to retrieve source. SDK exports return source directly.
- Copy the module as `order.mjs` to a project with Playwright and Chromium installed. The CLI reads `TETHER_URL` and `TETHER_INPUT_order` from its environment. Run `node order.mjs` for a fresh context. For authenticated pages pass your own Playwright Page, already at the same site and starting state.

```js
import { run } from "./order.mjs"
const result = await run(page, { order: "B205" })
```

- Inside Tether, use `preset({op:"run",taskId,sessionId,pageId,seq,inputs:{order:"B205"}})` on a prepared, authorized page. It returns a taskId for that run.
- Each recording covers one page and origin and up to 64 steps. The export includes portable fills, clicks, key presses, hovers, waits and reads. Explicit navigation, raw code, unsupported checks or unresolved targets can mark a task `notPortable`. Start a fresh task on the desired page if needed. Separate tabs, uploads and dialogs need their own handling. Review site-specific preconditions before replay.

## Recover after context loss

1. Find the ID with `trace({op:"tasks",offset:0})` if needed. Use `trace({op:"resume",taskId})` for goal, rules, progress, last steps, next action and sequence. Include changed `goal`, `rules` or `next` to replace them. Each note supports 400 characters.
2. For `needsBinding`, authorize the original tab again. Check the origin and current state with reads only, then use `trace({op:"resume",taskId,sessionId,pageId})` with its fresh IDs. The checkpoint carries no browser access.
3. For `pendingWrite`, inspect the outcome using reads. If established, pass `outcome:"applied"` or `"not_applied"` to resume. Leave uncertain outcomes pending. Do not reissue the original batch.
4. On `more` or resumed `remaining`, resolve any `pendingWrite` and the cause of any failure first. If the current step is still needed, send `execute({sessionId,pageId,seq:nextSeq,continue:true,inputs})` with the needed inputs. Each read returns up to 600 characters. Batches pause between steps at the time or output limit. Use `trace({op:"discard",taskId})` to abandon a known unfinished batch. When the task ends, call `release({sessionId,seq})` with the next sequence number, including on failure.

The Broker stores per-identity checkpoints under `tasks/` beside its configuration. They retain notes, origin and parameterized steps across restarts. Keep sensitive data out of notes, selectors and expected text. Fill arguments, browser grants, cookies and read results are excluded. Legacy manually saved presets can contain literal values.

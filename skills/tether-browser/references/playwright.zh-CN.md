# 在 Tether 中生成可复用的 Playwright 脚本

[English](playwright.md) · [Tether](../SKILL.zh-CN.md)

Tether MCP 默认提供全部 35 个工具。短上下文模型可在 MCP 进程设置 `BB_MCP_PROFILE=compact`，重连后只列出 18 个浏览器任务工具。授权规则保持不变。`reload_extension` 仅在完整模式提供。

## 探索一次

以下用 JavaScript 写法表示 MCP 调用，返回值均已解析。先核实入口网址，示例中的名称和选择器按实际页面替换。

```js
const request = await requestSession({
  mode: "newGroup", url, goal: "查询订单状态",
  rules: "只查询一次，不修改订单", next: "定位订单表单"
})
```

将已批准的响应作为 `grant`。若待审批，请用户在弹窗批准，并在 120 秒内轮询 `approvalStatus({pendingId:request.pendingId})`。被拒或过期后停止本次请求。

```js
const { sessionId, taskId } = grant
const page = { sessionId, pageId: grant.pages[0].pageId }
const view = await snapshot({ ...page, match: ["订单号", "查询"] })
```

MCP 文字快照默认最多 1600 字符。`match` 在折叠重复行前搜索。增量、范围和截断规则见[页面读取](browser.zh-CN.md#读取目标区域)。

同一组步骤只选一种执行方式。

- **逐步探索**　下一步取决于页面结果时，将读到的输入框 ref 用于 `fill({...page,seq,ref,value,input:"order"})`。核对结果后，用按钮自己的 ref 执行 `click`，或对输入框执行 `press` 并指定 `key:"Enter"`。每次写入递增 `seq`，随后核实匹配的订单。
- **批量执行**　控件和结果区域都已明确时，一次执行已知步骤。在需要根据结果做选择的位置结束本批。下例假设页面只有一个初始隐藏的 `output`，查询完成后才显示订单号及状态。

```js
const steps = [
  { op: "fill", label: "订单号", input: "order" },
  { op: "click", role: "button", name: "查询" },
  { op: "wait", selector: "output" },
  { op: "read", selector: "output", as: "status" }
]
const result = await execute({
  ...page, seq: 1, steps, inputs: { order: "A137" }, next: "核对结果"
})
```

示例中的 `seq:1` 假设之前没有写入。每步只用一种定位方式，可选精确的角色与名称、标签、文字或 CSS。整批占一个序号。`press` 同时需要点击和填写权限。每步检查页面、来源和所需权限，明确禁止 execute 的规则仍生效。[原始脚本模式](browser.zh-CN.md#执行脚本)需要明确的 execute 权限。

继续前检查 `error`、`failedStep`、`completed` 和 `pendingWrite`。有 `more` 时，保留每次返回的部分 `data`。核对 `data.status` 包含 A137 和实际订单状态，并查看 `truncated` 是否列出未读完整的字段。如果结果区原本就可见，改用能区分本次查询的完成信号。

Tether 自动记录任务页上可回放的 `fill`、`click`、`press` 和 `hover`。用完整的 `locate` 结果查看 `portable`。为复用的输入指定参数名，未命名的字段会获得 `field1` 等名称。成功的文字等待或选择器可见性检查也能被记录。成功的网址或请求检查可能使任务标记为 `notPortable`。

## 导出与回放

- 回放前用 `preset({op:"get",taskId})` 核对来源、步骤和参数。回放会再次执行其中的写入，仅在本次任务允许时运行。调用 `preset({op:"export",taskId})` 后，模块保存在 MCP 客户端配置旁的 `scripts/<客户端配置文件名>/`。可用全局配置的 `scriptsDir` 替换父目录 `scripts`。返回 `file` 路径和参数名，仅在需要源码时传 `inline:true`。SDK 直接返回源码。
- 将模块复制为 `order.mjs`，放入已安装 Playwright 和 Chromium 的项目。命令行从环境读取 `TETHER_URL` 和 `TETHER_INPUT_order`，执行 `node order.mjs` 会新建浏览器上下文。需要登录时，传入已登录且处于同源起始页面的 Playwright Page。

```js
import { run } from "./order.mjs"
const result = await run(page, { order: "B205" })
```

- 在 Tether 内，准备好已授权的起始页面后调用 `preset({op:"run",taskId,sessionId,pageId,seq,inputs:{order:"B205"}})`，返回这次回放的 taskId。
- 单个任务限同一页面、同一来源、最多 64 步。可导出填写、点击、按键、悬停、等待和读取。显式导航、任意代码、不支持的检查或缺少可靠定位器可能产生 `notPortable`，可从目标页面开启新任务。多标签页、上传和对话框需要单独处理。回放前确认页面初始状态。

## 压缩后恢复

1. 忘记 ID 时用 `trace({op:"tasks",offset:0})` 查找。用 `trace({op:"resume",taskId})` 找回目标、规则、进度、最近操作、下一步和序号。传入更正后的 `goal`、`rules` 或 `next` 即可更新，每项最多 400 字符。
2. 出现 `needsBinding` 时重新授权原标签页，先用只读操作核对来源和页面状态，再用 `trace({op:"resume",taskId,sessionId,pageId})` 绑定新授权。检查点不授予浏览器访问权。
3. 出现 `pendingWrite` 时只读核实。确认生效或未生效后，向 resume 传 `outcome:"applied"` 或 `"not_applied"`。结果未知时保持待核实，不重发原批次。
4. 出现 `more` 或恢复后有 `remaining` 时，先解决 `pendingWrite` 和失败原因。核实当前步骤仍需执行后，按需补齐输入并调用 `execute({sessionId,pageId,seq:nextSeq,continue:true,inputs})`。每次读取最多 600 字符，接近耗时或输出上限时在步骤之间暂停。确定要放弃剩余步骤时用 `trace({op:"discard",taskId})`。任务结束时用下一个 `seq` 调用 `release({sessionId,seq})`，失败时同样释放。

Broker 将检查点按客户端身份隔离，保存在配置旁的 `tasks/` 中。重启后保留任务说明、来源和参数化步骤。说明、定位器和预期文字中不要放敏感信息。填写参数值、浏览器授权、Cookie 和读取结果不写入检查点。旧版手写预设可以包含原始值。

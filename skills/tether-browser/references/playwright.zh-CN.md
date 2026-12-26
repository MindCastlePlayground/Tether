# 在 Tether 中生成可复用的 Playwright 脚本

[English](playwright.md) · [Tether](../SKILL.zh-CN.md)

Tether MCP 默认提供全部 34 个工具。短上下文模型可在 MCP 进程设置 `BB_MCP_PROFILE=compact`，重连后只列出 18 个浏览器任务工具。授权规则保持不变。

## 探索一次

以下用 JavaScript 写法展示 MCP 调用。先打开目标页面，按实际网页替换入口 URL、控件名称和预期结果。

```js
const grant = await requestSession({
  mode: "newGroup", url, goal: "查询订单状态",
  rules: "只查询一次，不修改订单", next: "定位订单表单"
})
// 若请求待审批，等 approvalStatus 返回批准结果后再从中读取 ID。
const { sessionId, taskId } = grant
const page = { sessionId, pageId: grant.pages[0].pageId }
const view = await snapshot({ ...page, scope: "form", refs: false })
```

MCP 快照默认最多 1600 字符，折叠重复行。`match` 在折叠前搜索，`diff:false` 刷新当前视图，`compact:false` 在长度限制内读取完整视图。相同视图会返回 `unchanged`。收到 `delta:true` 时，从 `line` 指定的行开始，用 `tree` 替换 `removed` 行，行号从 1 开始。普通操作会自动观察最近的紧凑视图。ref 仅在当前连接的对应页面内使用。

步骤未确定时，按递增序号调用 `fill({...page,seq,ref,value,input:"order"})` 和 `click({...page,seq,ref,next})`。Tether 在操作前验证角色与名称、唯一 CSS 定位器或唯一可点击短文本，可用 `locate` 查看 `portable`。未命名的字段自动使用 `field1` 等参数名。可用 `{op:"press",label:"搜索",key:"Enter"}` 提交，或用 `{op:"hover",text:"分类"}` 悬停。按键同时检查 click 和 fill 权限。已知步骤可以直接批量执行，避免重复操作。

```js
const steps = [
  { op: "fill", label: "订单号", input: "order" },
  { op: "click", role: "button", name: "查询" },
  { op: "wait", text: "已签收" },
  { op: "read", selector: "output", as: "status" }
]
const result = await execute({
  ...page, seq: 1, steps, inputs: { order: "A137" }, next: "核对结果"
})
```

每步只用一种定位方式，可选精确的角色与名称、标签、文字或 CSS。`wait` 支持 `hidden:true` 或用 `contains:true` 匹配部分文字。检查 `error`、`data.status`、`truncated` 和 `more`。整批只占一个 seq。每步检查页面授权、同源及对应的点击、填写或读取权限，明确禁止 execute 的规则仍生效。[原始脚本模式](browser.zh-CN.md#执行脚本)需要明确授权。

## 导出与回放

- 按需用 `preset({op:"get",taskId})` 检查记录。调用 `preset({op:"export",taskId})` 后，模块保存在 MCP 客户端配置旁的 `scripts/<客户端配置文件名>/`。可用全局配置的 `scriptsDir` 替换父目录 `scripts`。返回 `file` 路径和参数名，仅在需要源码时传 `inline:true`。SDK 直接返回源码。
- 将模块复制为 `order.mjs`，放入已安装 Playwright 和 Chromium 的项目。命令行从环境读取 `TETHER_URL` 和 `TETHER_INPUT_order`，执行 `node order.mjs` 会新建浏览器上下文。需要登录时，传入已登录且处于同源起始页面的 Playwright Page。

```js
import { run } from "./order.mjs"
const result = await run(page, { order: "B205" })
```

- 在 Tether 内，准备好已授权的起始页面后调用 `preset({op:"run",taskId,sessionId,pageId,seq,inputs:{order:"B205"}})`，返回这次回放的 taskId。
- 单个任务限同一页面、同一来源、最多 64 步。可导出填写、点击、按键、悬停、等待和读取。显式导航、任意代码、不支持的检查或缺少可靠定位器可能产生 `notPortable`，可从目标页面开启新任务。多标签页、上传和对话框需要单独处理。回放前确认页面初始状态。

## 压缩后恢复

1. 忘记 ID 时用 `trace({op:"tasks",offset:0})` 查找。用 `trace({op:"resume",taskId})` 找回目标、规则、进度、最近操作、下一步和序号。传入更正后的 `goal`、`rules` 或 `next` 即可更新，每项最多 400 字符。
2. 出现 `needsBinding` 时重新授权原标签页，核实当前页面状态，再用 `trace({op:"resume",taskId,sessionId,pageId})` 绑定新授权。检查点不授予浏览器访问权。
3. 出现 `pendingWrite` 时只读核实。确认生效或未生效后，向 resume 传 `outcome:"applied"` 或 `"not_applied"`。结果未知时保持待核实，不重发原批次。
4. 仍有 `remaining` 或 `more` 时，按需补齐输入并调用 `execute({sessionId,pageId,seq:nextSeq,continue:true,inputs})`。每次读取最多 600 字符，接近耗时或输出上限时在步骤之间暂停。确定要放弃剩余步骤时用 `trace({op:"discard",taskId})`。验证完成后释放授权。

Broker 将检查点按客户端身份隔离，保存在配置旁的 `tasks/` 中。重启后保留任务说明、来源和参数化步骤。说明、定位器和预期文字中不要放敏感信息。填写参数值、浏览器授权、Cookie 和读取结果不写入检查点。旧版手写预设可以包含原始值。

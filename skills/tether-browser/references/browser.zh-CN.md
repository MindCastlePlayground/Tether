# Tether 浏览器访问

[English](browser.md) · [Tether](../SKILL.zh-CN.md)

## 定位并连接

通过已配置的 Tether MCP 连接浏览器。不同宿主的工具前缀可能不同，按方法名查找。用 `capabilities({})` 查看 `browserConnected`、`available`、`snapshotViews` 和 `policy`。精简模式省略了 `html`、`createTab`、`dialog`、`network`、`reload_extension` 等工具，以宿主实际列出的方法为准。

缺少配置时查看[安装说明](install.zh-CN.md)，从已安装技能的 `installation.json` 获取 `runtime`、`mcpCommand` 和 `configFile`。连接故障见[设置与排错](setup.zh-CN.md)。MCP 可按需启动 Broker。用户要求保持停止时只做离线检查，为启动器设置 `BB_BROKER_AUTOSTART=0`。宿主缺少 MCP 或用户要求编写代码时参阅 [SDK 示例](sdk.zh-CN.md)。

## 获取目标页面

1. 新任务使用 `newGroup`。用用户提供的目标 URL 调用 `requestSession({mode:"newGroup",url:"https://..."})`；只有在空白任务页面有用时才省略 `url`。
2. 对已有标签页，用 `availableTabs({})` 匹配标题和网址，再用 `requestSession({mode:"attachExisting",tabId})` 接管。无法枚举或有多个可能的目标时，调用 `requestSession({mode:"attachExisting"})` 让用户手动选择。输入数据前核实获批页面。
3. 返回 `status:"approved"` 时，直接使用结果中的 `sessionId`、`taskId` 和 `pages[0].pageId`。浏览器的数字 `tabId` 不能替代授权返回的 `pageId`。
4. 结果为 `pending` 时，请告知用户打开 Tether 工具栏弹窗并批准/选择标签页，然后按适合任务的有限等待时间轮询 `approvalStatus({pendingId})`。请求会在 120 秒后过期。用户拒绝后，请求即告结束；不要悄悄重新请求来绕过拒绝。过期后，仅在用户仍希望访问时续请求。

自动批准默认启用：已认证客户端可以创建任务组并附加到指定的现有 HTTP(S) 标签页。关闭自动批准总开关后，`availableTabs` 禁止使用，必须在弹窗中选择现有页面。开关保存在 `chrome.storage.local`，扩展后台重新加载后仍保持原值。关闭开关不会撤销活动会话；可在弹窗中单独撤销会话。公开的 MCP/SDK 方法无法批准请求或更改此策略。

可在 `requestSession` 中传入 `groupName`（1–80 字符，不含控制字符，首尾空白会移除）。扩展中的“智能体命名标签组”开关启用时，新建的任务组使用该名称；关闭时使用默认名称。不会重命名用户已有组。“直接接管标签页”关闭时，请求需要人工批准，`availableTabs` 不可用；自动批准总开关与策略 `ask` 仍然生效。两个开关默认启用并保存到本机，切换只影响后续请求或新建任务组。

## 读取目标区域

下文的 `page` 代表 `{sessionId,pageId}`。示例只列出筛选条件时，实际读取页面仍需带上这两个标识。

- `snapshot(page)` 返回带 ref 的精简无障碍树。只读文字或按语义定位时才用 `refs:false`。指定区域时，用已知选择器作为 `scope`，或用读到的 ref 作为 `scopeRef`，两者互斥。不熟悉页面时先用 `outline:true` 找到区域。
- 筛选、折叠或截断后的快照可能缺行。先按记录编号缩小范围，再核对所在行。统计总数时优先读取站点显示的总数，或核实分页及覆盖范围。只读到部分数据时明确说明。
- 重复读取的快照或自动回读的 `after` 可能返回 `unchanged:true` 和空树，或用 `delta:true` 返回变化行。将增量应用到上次相同视图，从 `line` 指定的行开始，用 `tree` 替换 `removed` 行，行号从 1 开始。没有原视图时用 `diff:false` 重新读取文字快照。
- 缺少标记或属性时用 `html`。它包含主文档的隐藏数据，不含 iframe 内部文档、shadow root 或未写入属性的实时值。注意保护原文，分页和过期规则见 [HTML 读取](sdk.zh-CN.md#页面读取)。

### 视口和图像

纯文本需要位置时用 `snapshot({sessionId,pageId,view:"layout"})`。它列出当前主文档视口内有限的控件，包含 ref、名称、位置和状态，有助于区分重复或名称不完整的控件。坐标单位为 CSS 像素；用 ref 操作，动态页面操作前后核对状态。纯文本无法识别无标签画布中的图像，不要猜测。 `box` 依次表示相对视口的左边距、上边距、宽度和高度。`centerCovered` 表示中心被遮挡，`markers` 仅列出样式类线索，需结合操作前后的变化核实。

`view:"vision"` 返回相同控件列表和当前视口的 MCP JPEG 图像块。仅在宿主支持图像、模型能看图，且确有需要并允许发送视口时使用。视口可能包含隐私信息。用 `capabilities({}).snapshotViews` 查看连接提供的格式；该字段不能证明模型能看图。任一端不支持或不确定时使用 text 或 layout。可在 MCP 进程环境设置 `TETHER_MCP_IMAGES=off` 隐藏并禁用 vision。

扩展只在明确请求图片时读取授权标签的视口。它先丢弃一张低分辨率预览，以降低后台页面沿用旧画面的概率，再取当前画面，在本地缩放至长边最多 1,280 像素。只返回一张图。滚动、动画或异步更新期间，图片和控件状态仍可能不同步。后台截图等待上限为 6 秒，超时后，工具报 `image_timeout`，此次没有图像。原文档和视口未变且仍有读取权限时，响应可包含截图前采样的控件列表。行动前用 `layout` 或 `locate` 刷新。不要为截图激活后台标签。

默认 `view:"text"` 保留原有页面树。文字树和 `view:"layout"` 都可用 `match` 指定字面词或最多 8 个候选词，匹配任一词即可。例如 `match:["排序","下一页"]`。竖线按字面匹配。布局视图先按名称筛选，再优先列出带名称、无遮挡、有明确状态的控件，最多 64 个。布局视图的 `maxChars` 限制控件列表的 JSON 字符数，按缩短 ref 之前的长度计算，只返回完整控件。结果有 `truncated:true` 时可缩小匹配范围。`view:"vision"` 会发送整个视口，只传 `sessionId`、`pageId` 和 `view`。两种视口模式均不改变文字树的增量或自动回读缓存。

### 确定唯一目标

遇到嵌套文字或同名按钮时，用 `locate({...page,role:"button",name:"保存",exact:true})` 查看 `count`、`shown`、`truncated` 和候选上下文。多行都有“保存”时，用目标行的 `scopeRef` 限定查找范围。要复用选择器时，从完整结果核对 `selectorUnique`。ref 指向节点，列表可能复用同一节点显示另一条记录。

视口中找不到目标时，`locate({name:"下一页",quick:true})` 可以按控件名称搜索，也能找到只有图标和无障碍名称的按钮。相似选项可单独用 `terms:["蓝色","加厚","120"]`，同一控件名称须包含全部词，顺序不限。最多 8 词，可用 `scopeRef` 限定范围。不要与 `text`、`role`、`name`、`selector`、`ref` 或 `exact:true` 混用。

短文字用 `locate({text:"42",exact:true,quick:true})`。无障碍名称可能比按钮文字更长。查询超出 10 项时，名称和文字查找优先列出完整匹配项。同一控件内标题或图片重复父级名称时，只列出所属控件。独立可操作的子项和同名兄弟控件仍分别返回。根据实际名称和位置消除歧义。新建后台页正从空白文档导航时，首次读取最多等 3 秒，按实际到达的地址检查权限。仍为 `page_not_ready` 时先确认页面是否在加载。

只需引用或状态时，用 `locate({quick:true,...})` 跳过生成选择器、上下文和可操作祖先。加上 `details:true` 可读 HTTP(S) 链接的来源 `linkOrigin`，不含查询参数。新建标签后可立即等待文字、网址或可见性，初始空白页计入等待时间。可见性检查覆盖所有匹配项。

同名控件可按 `inViewport` 区分。它只表示元素矩形与当前框架视口相交，无法判断遮挡。用 `locate({details:true,...})` 读取矩形和 `state`，从目标元素起最多包含三级父元素。可对比操作前后的属性变化，单看类名无法确认选中。精简快照会略去超过 256 字符的网址行，用 `snapshot({scopeRef:ref,compact:false,...})` 可读完整链接。直接操作和回放均不主动激活标签，但网页可能自行打开前台新页。需要后台打开时，先核对 HTTP(S) 目标地址，再用 `createTab`。

## 操作并核对结果

每次元素操作只传 `ref` 或 `selector` 其中一个，优先用当前 ref。搜索框可用指定目标的 `press` 加 `key:"Enter"` 提交，悬停菜单用 `hover` 展开。先看结果页面或菜单，再决定下一步。已知步骤见[批量执行与录制](playwright.zh-CN.md)。

同一会话只保留一个写入方。跨标签页串行执行写操作，从 `seq:1` 开始，出错后也要递增。每次对话框调用和每个文件分块各占一个序号。例如填写用 1，点击用 2，之后只读的 `wait` 不占序号，若没有其他写入，`release` 用 3。

精简文字快照未使用 `outline:true` 或 `depth` 时，MCP 会在元素操作后自动回读相同区域。布局和图像视图保留上次的文字快照设置。结果出现在其他位置时，传入 `observe:{match:["已保存","错误"]}`，也可用 `scope` 或 `scopeRef` 指定回读区域。

点击只需控件状态时用 `observe:"target"`，本次跳过 `after.tree`。另行验证时可用 `observe:false` 同时跳过状态回执和页面树。

点击后先看 `feedback.semantic` 中的显式状态。深度 0、1、2 代表点击目标、父节点和祖父节点。`feedback.styles` 仅提供样式线索，其中 `classDelta` 表示样式类数量的增减，不能据此判定选中。同一文档内地址变化且原节点仍在时可以保留回执。请求回读时，`after.navigated` 包含地址变化，`after.documentChanged` 标记文档替换。节点替换、观察受限、超时或传入 `observe:false` 时可能没有回执。需要确认异步结果时用 `wait` 或 `locate({ref,quick:true,details:true})` 核实，不要重复点击来确认。

异步结果用 `wait({...page,condition:"text",value:"已保存",timeoutMs:3000})` 或 `assert`。选择与本次操作相关、操作前尚未出现的信号。两者都会在超时前重试，默认 5 秒，最多 15 秒。只检查一次用 `timeoutMs:0`。文字在截断前按区分大小写的子串匹配，网址精确匹配。可见性和请求检查见[条件说明](sdk.zh-CN.md#条件与诊断导出)。

### 避免重复写入

解析 MCP 文本中的 JSON，检查 `isError`、`code`、`error` 和返回的 `passed`。操作成功后仍可能回读失败。

| 现场情况 | 下一步 |
| --- | --- |
| `ref_stale`、找不到目标或有多个候选 | 重读变化区域，重新确定记录。单步操作被拒且返回 `sideEffect:"none"` 时，用新目标和下一个 `seq` 操作。 |
| `observed:false`、`observationError` 或 `condition_timeout` | 单独读取受影响的记录、网址或新标签页。验证超时无法判断此前写入是否成功。 |
| 超时、断连、`sideEffect:"possible"` 或 `outcome_unknown` | 核对目标页或操作历史。存在待核实步骤时[从检查点恢复](playwright.zh-CN.md#压缩后恢复)。不要用重复写入来试探结果。 |
| `not_authorized` 或 `page_forbidden` | 停止操作该页，检查授权，尊重用户撤销权限的决定。用户仍希望访问时才重新申请。 |
| `debugger_busy`、`policy_denied` 或 `policy_invalid` | 说明具体冲突或被拒的动作。保留其他调试器和安全设置。参阅[连接排错](setup.zh-CN.md)。 |

### 遮挡和人工验证

控件中心被遮挡时，`layout`、`vision` 和 `locate` 可返回 `centerCovered:true` 和 `coveredBy`。后者描述弹窗、嵌入页面、固定浮层或其他遮挡物，并在可用时附上弹窗、框架或全屏固定浮层的简短标签，也可读取明确关联的标题。它不读取遮挡框架内部。优先检查遮挡。人工验证由用户处理，不要尝试点击其后方的控件。

当模态弹窗、框架或全屏固定浮层持续挡住控件可见部分的中心和四个内角采样点时，直接点击在记录写入前返回 `target_obscured` 和 `sideEffect:"none"`。未发出点击输入。页面状态变化后重新定位。其他遮挡仍由 Playwright 检查命中。收到 `outcome_unknown` 时先核验，不得自动重放。

需要登录、确认通行密钥或完成人工验证时，说明用户需要处理的标签页和步骤，暂停操作该页。用户处理完后，核对网址和新读取的页面信号，例如预期的账号菜单。保留用户改动，只做余下步骤。

## 标签页、对话框和文件

- 链接可能打开新标签页时，先用 `listTabs({sessionId})` 查看已授权页面。新弹窗尚未授权时，在 `popupCandidates({sessionId})` 中核对来源页和目标地址，再调用 `adoptPopup({sessionId,seq,openerPageId,tabId})`。保留返回的 `pageId` 和 `taskId`，两页共用会话序号。
- JavaScript 对话框可用 `dialog({...page,seq,action:"list"})` 查看，即使点击尚未返回也可调用。每次调用都需新 `seq`。核对消息后，只对目标 `dialogId` 执行 `accept` 或 `dismiss`。未处理的对话框 15 秒后自动关闭，随后核对原操作结果。
- 文件输入框最多接受 8 个文件，每个 16 MiB，合计 32 MiB。下载仅限同源 GET，最大 16 MiB。分块、框架和限制见[文件传输](sdk.zh-CN.md#文件对话框和弹窗)。

## 方法参数

| 方法 | 参数 | 用途 |
| --- | --- | --- |
| `capabilities` | `{}` | 检查桥接就绪状态和支持的方法 |
| `availableTabs` | `{}` | 自动访问启用时发现现有 HTTP(S) 标签页 |
| `requestSession` | `{mode,url?,tabId?,groupName?,goal?,rules?,next?}` | 请求 `newGroup` 或 `attachExisting` |
| `approvalStatus` | `{pendingId}` | 获取审批状态和已授权标识符 |
| `listTabs` | `{sessionId}` | 获取当前已授权的 `pages` |
| `network` | `{sessionId,pageId,op,requestId?,url?,type?,offset?,limit?,maxChars?}` | `start`/`list`/`detail`/`body`/`stop`/`clear`，或 `http` 将已采集的请求和响应导出为 `.http` 文本；见 [SDK 用法](sdk.zh-CN.md) |
| `snapshot` | `{sessionId,pageId,view?,scope?,scopeRef?,outline?,depth?,maxChars?,compact?,match?,refs?,diff?}` | 获取带 ref 的简易无障碍树 |
| `html` | `{sessionId,pageId,offset?,maxChars?,captureId?}` | 分页读取不可变的主文档 HTML |
| `locate` | `{sessionId,pageId,text?,role?,name?,terms?,exact?,details?,quick?,selector?,ref?,scope?,scopeRef?}` | 列出匹配元素及唯一选择器 |
| `fill` | `{sessionId,pageId,seq,ref?,selector?,value,input?,next?,observe?}` | 填写字段（ref 与 selector 二选一） |
| `press` | `{sessionId,pageId,seq,ref?,selector?,key,next?,timing?,observe?}` | 对指定元素按键，如 Enter、Escape、Tab 或方向键。需 click 和 fill 权限。 |
| `hover` | `{sessionId,pageId,seq,ref?,selector?,next?,timing?,observe?}` | 悬停，不触发点击。需 click 权限。 |
| `click` | `{sessionId,pageId,seq,ref?,selector?,next?,timing?,observe?}` | 点击匹配的元素（ref 与 selector 二选一） |
| `navigate` | `{sessionId,pageId,seq,url}` | 将已授权页面导航到 HTTP(S) 地址 |
| `createTab` | `{sessionId,seq,url?}` | 添加任务页面；返回 `pageId` |
| `closeTab` | `{sessionId,pageId,seq}` | 关闭由本会话创建的页面 |
| `reload_extension` | `{extensionId}` | 按明确请求重载已接入的扩展，仅完整模式提供 |
| `release` | `{sessionId,seq}` | 结束授权，但不关闭保留的页面 |

## 扩展重载

普通模式下，仅在用户明确要求且目标扩展已主动接入时使用 `reload_extension({extensionId})`。使用 32 位小写 Chrome 扩展 ID（字母 a–p）。无需 `sessionId`、`pageId` 或 `seq`，重载不会自动刷新网页。

建议仅在开发版接入。从已安装的 Tether 扩展目录复制 `tether-reload.js` 到目标后台脚本所在目录。安装后的文件已绑定本次安装的 Tether ID。在 MV3 module service worker 顶层加入 `import './tether-reload.js'`，经典 worker 使用 `importScripts('./tether-reload.js')`。若清单已有 `externally_connectable`，保留原规则并将本机 Tether ID 加入 `ids`。直接复制源码模板时，将 `YOUR_TETHER_ID` 替换为实际 Tether ID。该脚本只接受指定 Tether 的请求。首次接入后，在浏览器扩展管理页手动重载目标一次。

成功返回 `{extensionId,reloaded:true,version}`。未接入、禁用或不存在时返回 `extension_unavailable`。`extension_reload_unconfirmed` 表示未收到有效确认或等待超时，先检查目标再决定是否重试。重载 Tether 自身会返回 `extension_self_reload`。信使独立沙箱的同名工具还支持重载已启用的额外解包扩展，无需接入。

## 完成或恢复

用 `release({sessionId,seq})` 释放会话前，关闭不再需要且由会话创建的页面。保留用户标签页、结果页和仍待核实的页面。任务失败时也要释放，检查返回结果，未确认释放时明确说明。只断开本任务独占的连接。

跨连接交接时，原连接先停止写入并释放授权。交接信息包括标签页标题、可安全分享的网址、已知的浏览器 `tabId`、已核实的改动和剩余目标。新连接需自行申请 `attachExisting` 并获取新 ref。会话标识、审批和写入序号仅在原连接内有效。

## 执行脚本

`execute({sessionId,pageId,seq,mode,code,timeoutMs?})` 在一个已授权页面运行异步 JavaScript 函数体。用 `return` 返回 JSON 值，省略时返回 `null`。使用下一个写操作 `seq`，先检查 `error`，再读取 `value`。失败或超时后，先核对页面状态再尝试重跑，前面的步骤可能已经执行。

运行时所有者可通过下列策略按客户端和站点开启脚本执行：

```sh
tether policy add --effect allow --actions execute --client codex --origin https://app.example.com
```

- `mode:"playwright"` 提供 `page` 和用于 Tether 快照引用的 `ref(id)`。用 `locator`、`getByRole`、`getByLabel`、`getByText`、`nth` 定位，再用 `click`、`fill`、`press`、`hover`、`check`、`uncheck`、`selectOption`（按值）、`scrollIntoViewIfNeeded`、`waitFor`（等待可见）、`isVisible`、`count`、`innerText`、`inputValue` 或 `getAttribute` 操作。页面还提供 `url()`、`title()`、`ariaSnapshot()` 和同源 `goto(url)`。每个操作都要 `await`，并沿用相应动作的策略。脚本无法使用 Node 或本机文件系统接口。
- `mode:"javascript"` 提供主框架隔离环境中的 `document`、`window` 和浏览器 API。它共享页面 DOM 和 Web 权限，要求同时具备页面的 observe、click、fill、navigate 权限。超时后，脚本已在浏览器中启动的工作可能继续。

两种模式默认超时 8 秒、上限 15 秒。脚本最多 16,000 字符，序列化结果最多 30,000 字符。

```javascript
// playwright：保存、等待成功提示并取回文本
await page.getByRole("button", { name: "保存" }).click();
await page.getByText("已保存").waitFor();
return { message: await page.getByText("已保存").innerText() };
```

```javascript
// javascript：读取表格第一列
return Array.from(document.querySelectorAll("tbody tr td:first-child"), cell => cell.textContent.trim());
```

## 诊断与旧版预设

用 `diagnose({})` 检查 Broker、Native Host、浏览器和策略状态。排查请求失败时，在获准的操作前开启[网络采集](sdk.zh-CN.md#网络流量检查)，按网址筛选列表，只检查相关请求。结束后停止采集，报告中省略凭据和私密正文。

- `records({op:"list"|"export"|"clear"})` 管理当前认证 client identity 的内存运行元数据，最多 200 条。记录不含 URL、页面正文、选择器或值；不同连接按身份隔离，Broker 重启后日志清空。CLI 使用已配置 Agent 身份导出：`tether records --runtime PATH --output PATH`。
- `trace({op?:"list"|"export"|"clear",offset?,limit?})` 管理当前身份最近 100 条内存轨迹。自动记录的填写使用参数名。清空内存轨迹不影响已保存的任务。
- `preset({op:"save"|"get"|"list"|"delete"|"export"|"run",id?,title?,steps?,sessionId?,pageId?,seq?})` 保存步骤（`save`）、读取、把已保存预设编译成 Playwright 脚本（`export`），或在已授权页面上执行（`run`，从 `seq` 起）。步骤为 `navigate`（`url`）、`click` 或 `fill`（`selector`，或 `role` 与 `name`；`fill` 含 `value`）、`check`（`condition`、`expect`，`visible`/`hidden` 另需 `selector`）。填写值按原样保存并写入脚本。`export` 返回导入 `playwright` 的 JavaScript。`run` 返回 `results`、`stopped` 和 `nextSeq`，并在首个被拒绝、不确定或失败的步骤停止。预设保存在该客户端身份的 Broker 内存中，直到 `delete` 或 Broker 重启。`<checkout>/docs/REPLAY-DESIGN.zh-CN.md` 中的另一份设计不是这组 API。

排查点击、悬停或按键耗时时可传 `timing:true`。返回的 `timing.brokerMs` 包含排队、权限检查和任务录制。`timing.stages` 逐段给出用时 `ms` 和发出的浏览器命令数 `commands`。若有滚动检查或鼠标事件，`timing.pointer.scroll` 和 `mouse` 分别表示从输入阶段开始到首次发出对应命令的毫秒数。`quads` 标记首次读取元素四角坐标。`scrollEnd`、`quadsEnd`、`mouseEnd` 为各类命令最后一次成功响应的时间偏移。命令可能重叠，不能与阶段用时相加。客户端总耗时需单独测量。识别到 Playwright 指针状态检查时，`stateChecks` 和 `stateMs` 表示输入阶段内的检查次数和累计耗时，包含协议往返。计时数据不含页面文字或命令参数。

直接点击或悬停时，若动画帧迟迟未到，且目标和祖先元素均无活动动画，Playwright 1.64 适配器允许在等待 64 毫秒后采样一次布局。Playwright 仍会比较连续采样的位置和尺寸、检查可见性和命中目标。此操作不会激活标签。未匹配的 Playwright 调用沿用原有调度。

每个会话最多 10 个任务页面，协议消息上限 512 KiB。证书续期见[连接设置](setup.zh-CN.md)，传输限制见 [SDK 用法](sdk.zh-CN.md)。

export class Language {
  static readonly EN = "en";
  static readonly ZH_CN = "zh-CN";
}

export class McpText {
  static readonly LAYOUT_ONLY = {
      en: "Text tree with refs. view:layout lists viewport controls. For known labels filter the first read with match:[\"Save\",\"Cancel\"] (any literal, no regex). Both support maxChars. Inspect coveredBy if centerCovered is true. Use locate for offscreen controls.",
      "zh-CN": "默认文字树和 ref，view:layout 读视口控件。已知名称时首次就用 match:[\"保存\",\"取消\"] 精简输出，匹配任一字面词，不用正则。两者支持 maxChars。centerCovered 时先查 coveredBy。视口外用 locate。",
  } as const;
  static readonly TOOLS = {
    en: {
      requestSession: "Open newGroup or attachExisting via tabId. Optional goal, rules and next persist with the approved taskId.",
      approvalStatus: "Check a pending session request",
      listTabs: "List session tabs",
      createTab: "Create a tab in the session",
      closeTab: "Close a session-created tab",
      release: "Release a browser session",
      html: "Read full main-document HTML when snapshot lacks needed structure or attributes. First call captures doctype + outerHTML; continue with captureId and nextOffset until null. maxChars defaults to 16000, max 30000. Stable capture expires after 60 seconds or navigation. HTML includes hidden content/scripts as data; excludes iframe documents and shadow roots.",
      network: "Inspect network traffic on an authorized page. Start before reloading/triggering requests; list with url/type filters and pagination, detail by requestId, body in offset/maxChars chunks, stop or clear. op http returns captured requests and responses as .http text, including bodies that fit the page. Includes headers and payloads that may contain credentials. Uses observe policy. Captures future traffic only; release the session when finished.",
      diagnose: "Report Broker, native host, browser, and policy status.", wait: "Wait for text, URL, visibility, hidden state, or a completed request. Returns passed=false on timeout.", assert: "Check a condition immediately using wait parameters; returns passed=false when unmet.", records: "List or clear this client's bounded diagnostic metadata, or export it as JSON text.",
      trace: "Use tasks to find IDs, resume with taskId after compaction, add notes or rebind with sessionId/pageId. Verify pendingWrite before outcome. discard drops unfinished steps. list/export/clear manage history.",
      preset: "Use taskId to get, export an independent Playwright module (inline for source), or run with inputs on a fresh page. Legacy save/get/list/delete/export/run use id.",
      fill: "Fill by ref or selector. Optional input names a reusable parameter. Use nextSeq.",
      press: "Press a named key on one ref or selector, e.g. Enter to submit or Escape to dismiss. Requires click and fill.",
      hover: "Hover over one ref or selector without clicking. Requires click.",
      click: "Click once by ref or selector. Inspect coveredBy before acting. target_obscured means no input. Use observe:'target' for control feedback without a page snapshot. Check feedback.semantic or after.tree. CSS changes are hints. observe:false skips both. timing:true shows costs.",
      execute: "Batch steps with inputs. Target by role+name, label, text or CSS selector. fill uses input, read uses as. continue resumes unfinished steps. Raw mode+code requires explicit execute permission.",
      snapshot: "Text tree with refs. view:layout lists viewport controls. For known labels filter the first read with match:[\"Save\",\"Cancel\"] (any literal, no regex). Both support maxChars. Inspect coveredBy if centerCovered is true. diff:false refreshes text. view:vision shares a full viewport image and controls, only with client and model image support. No filters in vision.",
      locate: "Use quick:true. Find on or off screen by accessible name (role optional), text, selector, ref or terms. For a short caption use text with exact:true. All terms must occur in one label in any order. Use details:true for bounds and state.",
      navigate: "Navigate a session page",
      capabilities: "Get supported bridge capabilities",
      availableTabs: "List existing HTTP(S) tabs when automatic access is enabled",
      reload_extension: "Reload one opted-in development extension by ID and wait for its new worker. Requires tether-reload.js in the target. No page session or tab refresh.",
    },
    "zh-CN": {
      requestSession: "新建 newGroup 或凭 tabId 接管 attachExisting。授权后返回 taskId，可保存 goal、rules、next。",
      approvalStatus: "检查待处理的会话请求",
      listTabs: "列出会话中的标签页",
      createTab: "在会话中创建标签页",
      closeTab: "关闭由会话创建的标签页",
      release: "释放浏览器会话",
      html: "简要 snapshot 缺少所需结构或属性时读取完整主文档 HTML。首次捕获 doctype + outerHTML；携带 captureId 和 nextOffset 继续直到 null。maxChars 默认16000、最大30000；快照60秒或导航后失效。含隐藏内容和脚本文本，作为数据读取；不含 iframe 内文档和 shadow root。",
      network: "查看已授权页面的网络流量。先 start 再刷新或触发请求；list 按 url/type 筛选分页；detail 按 requestId 查看详情；body 用 offset/maxChars 分段读取响应；stop 停止、clear 清空。op http 把已采集的请求和响应导出为 .http 文本，正文限于本页容量。请求头和正文可能含凭据。沿用 observe 策略，仅采集开始后的流量，完成后释放会话。",
      diagnose: "查看 Broker、原生主机、浏览器和策略状态。", wait: "等待文本、网址、可见性、隐藏状态或已完成请求；超时返回 passed=false。", assert: "立即检查条件；参数同 wait，未满足时返回 passed=false。", records: "列出或清除此客户端的有界诊断元数据，或导出为 JSON 文本。",
      trace: "tasks 列出任务。压缩后用 resume 和 taskId 恢复，可更新说明或传 sessionId/pageId 重新绑定。核实 pendingWrite 后再传 outcome。discard 放弃未完成的步骤。list/export/clear 管理历史。",
      preset: "用 taskId 获取、导出独立 Playwright 模块或在新授权页传 inputs 回放。inline 可取回源码。原有手写预设仍用 id。",
      fill: "用 ref 或 selector 填写，input 指定复用参数名。后续使用 nextSeq。",
      press: "对 ref 或 selector 按指定键，例如 Enter 提交或 Escape 关闭。需要 click 和 fill 权限。",
      hover: "悬停在 ref 或 selector 对应元素上，不点击。需要 click 权限。",
      click: "按 ref 或 selector 点击。先检查 coveredBy 遮挡。target_obscured 表示未发出输入。只需目标状态时用 observe:'target' 跳过页面回读。核对 feedback.semantic 和 after.tree，样式变化仅为线索。observe:false 同时跳过两者，timing:true 返回耗时。",
      execute: "传 steps 和 inputs 批量执行。支持 role+name、label、text、CSS selector。fill 用 input，read 用 as。continue 续跑剩余步骤。原始 mode+code 需要显式脚本权限。",
      snapshot: "默认文字树和 ref，view:layout 读视口控件。已知名称时首次就用 match:[\"保存\",\"取消\"] 精简输出，匹配任一字面词，不用正则。两者支持 maxChars。centerCovered 时先查 coveredBy。diff:false 刷新文字。仅宿主和模型都能看图且允许发送视口时用 view:vision 附整幅截图，不接受筛选。",
      locate: "优先 quick:true。按无障碍名称 name（role 可省略）、text、selector 或 ref 定位，含视口外。找短文字用 text 和 exact:true。相似选项可单独传 terms 数组，要求同一名称含全部词，顺序不限。details:true 查看位置和状态。",
      navigate: "导航会话中的页面",
      capabilities: "获取桥接支持的功能",
      availableTabs: "启用自动访问时列出已有的 HTTP(S) 标签页",
      reload_extension: "按 ID 重载已接入 tether-reload.js 的开发扩展，等待新后台实例响应。无需页面会话，保留当前网页。",
    },
  } as const;
}

export class McpHint {
  /** $1 is the extension folder to load. */
  static readonly BROWSER = {
    en: "browser_not_connected: no browser with the Tether extension is connected. Tether tried to start Chrome/Edge in the background. Open the browser, make sure the Tether extension is enabled (Load unpacked: $1), then retry.",
    "zh-CN": "browser_not_connected：没有已连接的浏览器扩展。Tether 已尝试在后台启动 Chrome/Edge。请打开浏览器并确认 Tether 扩展已启用（加载已解压的扩展程序：$1），然后重试。",
  } as const;
}

export class I18n {
  static select(explicit?: string, systemLocale?: string): typeof Language.EN | typeof Language.ZH_CN {
    if (explicit !== undefined) {
      if (explicit === Language.ZH_CN || explicit === Language.EN) return explicit;
      return Language.EN;
    }
    return systemLocale?.toLowerCase().startsWith("zh") ? Language.ZH_CN : Language.EN;
  }

  static language(): typeof Language.EN | typeof Language.ZH_CN {
    return this.select(process.env.BB_LANGUAGE, Intl.DateTimeFormat().resolvedOptions().locale);
  }
}

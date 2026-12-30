<p align="center">
  <img src="assets/logo.png" alt="Tether 标志" width="180">
</p>

<h1 align="center">Tether</h1>

<p align="center"><strong>连接你的浏览器。</strong></p>

[English](README.md) · [安装指南](docs/INSTALL.zh-CN.md) · [Install guide](docs/INSTALL.md) · [运行指南（英文）](prototype/README.md) · [运行指南（简体中文）](prototype/README.zh-CN.md) · [验收摘要](prototype/VERIFICATION.zh-CN.md) · [品牌资源](assets/README.zh-CN.md)

Tether 通过浏览器扩展和本机 TLS WebSocket Broker，让经过授权的本地客户端控制已运行 Chrome 中明确授予的页面。它不要求使用独立浏览器 profile。没有已连接的浏览器时，MCP 服务会在后台（`--no-startup-window`）启动已安装的 Chrome/Edge 以便扩展连接；设置 `BB_BROWSER_WAKE=0` 可关闭。

Tether 面向个人浏览器任务和小团队流程，适合 Agent 或脚本在限定授权下使用用户现有浏览器。信使沙箱是独立的无人值守测试环境，使用专用浏览器；普通 Tether 会话的安全边界由页面授权和策略控制。

扩展弹窗通过 Chrome 语言目录支持英文和简体中文。默认跟随浏览器语言；选择项保存在本机。机制及新增语言步骤见[国际化指南](docs/I18N.zh-CN.md) / [英文版](docs/I18N.md)。

## 功能

- 通过现有 Tether 工具[生成独立 Playwright 脚本](skills/tether-browser/references/playwright.zh-CN.md)。默认精简快照，自动记录点击与填写，可批量执行、压缩后恢复并在新授权页回放。短上下文模型可设置 `BB_MCP_PROFILE=compact`，只加载 18 个工具。
- 在已授权标签页运行 Playwright 操作序列或页面 JavaScript（`execute`）。[开启并使用 execute](skills/tether-browser/references/browser.zh-CN.md#执行脚本)。
- 用 `reload_extension({extensionId})` [重载指定的开发扩展](skills/tether-browser/references/browser.zh-CN.md#扩展重载)，保留当前网页和 Tether 会话。
- [信使测试沙箱](sandbox/README.md)：通过九个 MCP 工具无人值守测试扩展，提供容器命令、Playwright、截图和专用浏览器的完整 CDP 控制。
- 网络流量检查（`network`）：监听已授权页面的请求，查看请求头、请求正文、响应状态和响应正文，按 URL/类型筛选与分页读取。`op: "http"` 把已采集的请求和响应导出为 `.http` 文本。
- 支持工具（`diagnose`、`wait`、`assert`、`records`）可报告运行状态、等待页面条件，并导出最多 200 条按身份隔离的内存元数据。`trace` 恢复任务。`preset` 用 taskId 导出参数化脚本或回放，旧版手写预设仍保留原值。
- 可从 [Node 脚本上传文件、目录或粘贴图片](skills/tether-browser/references/sdk.zh-CN.md#目录上传和图片粘贴)，也可用完整模式的 MCP 分块上传。页面业务工具支持同源 GET 下载、JavaScript 对话框以及显式选择的弹窗。目录上传保留相对路径，图片可粘贴至指定元素或当前焦点。上传每文件上限 16 MiB；下载上限 16 MiB，且不捕获任意浏览器下载。
- 提供 Node.js、Python 客户端及 stdio MCP 服务。
- 可新建任务标签组（`newGroup`），也可接管客户端明确指定的一个已有 HTTP(S) 标签（`attachExisting`）。
- 按会话授予页面权限，并提供客户端认证、TLS 证书与 SPKI pin 校验、请求序号去重。
- 带 ref 的元素快照（`snapshot`）、按页读取完整主文档 HTML（`html`）、精确定位器查询（`locate`）；click/fill 会把 `button > div > span` 等嵌套文字解析为唯一元素，否则拒绝并给出候选。
- 默认仅监听本机；局域网监听需要显式配置，并为每个客户端配置匹配的凭据。

## 架构

```text
已运行的 Chrome → Tether MV3 扩展 → Native Messaging → 本机 TLS WebSocket Broker
                                                               ├─ Node.js SDK
                                                               ├─ Python SDK
                                                               └─ stdio MCP
```

## 快速开始

使用[安装指南](docs/INSTALL.zh-CN.md)通过 CLI 安装 Windows runtime 并加载浏览器扩展。根目录 npm 包为私有包，未发布到 npm；请从检出目录或本地 tarball 安装。仓库不含 lockfile，`npm install --package-lock=false` 会按本机 npm 配置的 registry/镜像解析依赖。历史目录名 `prototype/` 仍用于兼容路径，其中包含当前运行时源码和[运行指南](prototype/README.zh-CN.md)。

全新 Windows 安装需要 Node.js 22+ 和 Python 3.10+。安装器打开扩展管理页和目录后，仍需手动启用开发者模式、选择 **Load unpacked**，并选中扩展目录本身。完成这一步后 Tether 才能连接。升级和配置细节见[安装指南](docs/INSTALL.zh-CN.md)。

```powershell
npm install --package-lock=false
node bin/tether.mjs install
```
Tether 使用三段版本号。升级规则和同步命令见[版本约定](docs/DEVELOPMENT.zh-CN.md)，本次变更见 [3.10.0 发布说明](docs/RELEASE-v3.10.0.zh-CN.md)。
安装器会自动检测受支持的 Agent 宿主，一条命令完成 runtime 准备与配置，并打开扩展管理页和扩展目录。安装器本身不启动 Broker；加载扩展后默认由 `auto` 模式管理，每 30 秒探测一次。MCP 与 Native Host 都可拉起同一 runtime 的 Broker；共享 runtime 模式为 `off` 时，MCP 不会重新拉起。普通操作默认放行，`execute` 需显式授权，需要精细控制时可用 `tether policy` 添加 allow/deny/ask 规则。生成的 runtime 凭据与私钥应留在本机。

## 用户级全局配置

点击浏览器工具栏的 **Tether → 全局设置**，即可切换工具模式、调整快照长度和 MCP 语言、配置启动行为和文件路径。左侧显示实际编辑的配置文件，点击复制按钮可以核对路径。首次保存会创建文件。点击 **保存更改** 或按 `Ctrl+S`（macOS 用 `⌘S`）后，重连 MCP 使配置生效。更改启动选项不会立即启停正在运行的服务。

设置页通过本机 Native Host 读写文件，Broker 停止时也能使用。文件在编辑期间被其他程序改动时，页面会保留草稿并提示重新加载。使用旧版扩展时，请先更新运行时并重新加载扩展。

同一用户下的 Agent 和项目可以共用一份配置。执行 `tether config path` 查看路径，`tether config init` 创建文件，已有文件不会被覆盖。从仓库运行时用 `node bin/tether.mjs` 代替 `tether`。

- Windows 默认使用 `%APPDATA%\Tether\config.json`。
- Linux 和 macOS 默认使用 `~/.config/tether/config.json`，已设置绝对路径 `XDG_CONFIG_HOME` 时使用其下的 `tether/config.json`。
- 用环境变量 `TETHER_CONFIG_FILE` 指定其他绝对路径。CLI 可以用 `--config PATH` 覆盖本次选择。安装时指定的路径会传给所选 Agent 和扩展。扩展优先使用 Native Host 收到的环境变量，仅在某个 Agent 内覆盖的路径只影响该 Agent。

短上下文模型可以把以下字段合并到配置，保存后重连 MCP。

```json
{
  "mcpProfile": "compact",
  "snapshotMaxChars": 1200,
  "language": "zh-CN",
  "scriptsDir": "./scripts"
}
```

默认 `mcpProfile` 为 `full`，`snapshotMaxChars` 为 1600，允许 1 到 30000。导出脚本保存在 `scriptsDir/<客户端配置文件名>/`。可选 `browser` 为 `chrome` 或 `edge`，`browserWake` 和 `brokerAutostart` 为布尔值，仅控制 MCP 的自动启动行为。已有的 MCP 环境变量优先于文件中的同名设置。

`runtime` 指向已安装的运行目录，也可用 `tether config init --runtime PATH` 写入。CLI 显式的 `--runtime` 或 `--home` 优先。MCP 和 SDK 依次使用 `BB_CLIENT_CONFIG`、全局 `clientConfig`、`<runtime>/.local/agent.json`。文件内相对路径按配置文件所在目录解析。凭据、私钥和策略仍由运行目录管理。旧版 Windows 启动器可能固定客户端路径或过滤环境变量，更新方式见[连接说明](skills/tether-browser/references/setup.zh-CN.md)。

## 第一次浏览器任务

按此顺序操作：`capabilities` → `requestSession` → 检查 `approvalStatus` → 从批准结果或 `listTabs` 获取已授权的 `sessionId` 和 `pageId` → 用 `snapshot` 或 `locate` 确认元素 → 执行用户要求的操作 → 检查页面结果 → `release` 会话。写操作需串行执行，使用会话内递增的 `seq`，释放会话也需携带序号。写操作超时后，先核对执行结果，再决定后续动作。[浏览器 Skill](skills/tether-browser/SKILL.zh-CN.md)记录了当前工具参数和批准流程。

## 常用命令

常用 CLI 检查与控制：

```powershell
node bin/tether.mjs doctor --home "$env:LOCALAPPDATA\Tether"
node bin/tether.mjs extension --runtime "$env:LOCALAPPDATA\Tether\runtime" --browser chrome --open-browser
node bin/tether.mjs policy list
node bin/tether.mjs policy add --effect deny --actions fill,click,navigate --origin https://*.example.com
```

`doctor` 静态检查 runtime 元数据和预期文件，不测试连接，也不启动 Broker。`extension` 打开扩展加载页和目录。`policy` 用于查看或调整 runtime 的页面操作规则；默认策略为 `allow`，可按任务需要添加限制。

## 网络检查

触发请求前，调用 `network` 并设置 `op: start`，每个页面最多保留最近 500 条请求。用 `list` 查找请求 ID，`detail` 查看请求头和元数据，`body` 分页读取响应内容（通过 `nextOffset` 继续读取），`http` 把已采集的请求和响应导出为 `.http` 文本，`stop` 停止捕获并保留记录，`clear` 清除记录。每次调用都需携带已授权的 `sessionId` 和 `pageId`。元数据可能被截断，Chrome 也可能淘汰响应正文。捕获范围包括获授权的页面目标及同进程 frame；独立 worker 和进程外 iframe（OOPIF）不在当前桥接范围内。网络记录可能含 Cookie、授权头和私有正文，应按用户任务范围处理并避免写入日志。信使沙箱中的完整 CDP 权限仅作用于其专用测试浏览器。

## 排错与开发

| 现象 | 检查方式 |
| --- | --- |
| 浏览器未连接 | 加载或重新加载未打包扩展，检查弹窗和 `capabilities`。 |
| 会话一直等待 | 在扩展弹窗查看批准请求，并批准目标页面。 |
| 页面或元素缺失 | 刷新 `snapshot`/`locate` 结果，使用当前页面 ID 和 ref。 |
| 网络正文不可用 | 在触发请求前启动捕获，并等待请求完成；Chrome 也可能已淘汰正文。 |

开发时在仓库根目录运行 `npm test` 和 `npm run docs:check`；runtime 改动还需使用 `prototype/` 中的构建与测试命令。资料见[开发与发布](docs/DEVELOPMENT.zh-CN.md)、[SDK 参考](skills/tether-browser/references/sdk.zh-CN.md)和[协议指南](prototype/README.zh-CN.md)。

## 品牌

Logo 以青绿色连接环绕过深蓝色竖笔，形成小写 t。[品牌资源](assets/README.zh-CN.md)包含透明原图和扩展图标。

<img src="assets/popup-preview.zh-CN.png" alt="使用模拟扩展数据渲染的 Tether 授权弹窗" width="380">

*弹窗预览使用模拟数据，不连接运行中的 Broker。*

## 目录

- `assets/` — Tether 品牌资源。
- `prototype/` — 当前扩展、Broker、SDK、MCP 服务及初始化/构建脚本；保留历史目录名以兼容已有路径。
- `prototype/README.md` — 英文运行指南。
- `prototype/README.zh-CN.md` — 简体中文运行指南。
- [安装指南](docs/INSTALL.zh-CN.md) / [Install guide](docs/INSTALL.md) — 安装 CLI、配置支持的 Agent 并加载浏览器扩展。
- [国际化指南](docs/I18N.zh-CN.md) / [Internationalization guide](docs/I18N.md) — 弹窗语言、语言偏好和翻译流程。
- [验收摘要](prototype/VERIFICATION.zh-CN.md) / [Verification summary](prototype/VERIFICATION.md)。

- [开发与发布](docs/DEVELOPMENT.zh-CN.md) — `dev` 开发集成与 `main` 发布流程。
- [Tether 3.10.0 发布说明](docs/RELEASE-v3.10.0.zh-CN.md) / [English](docs/RELEASE-v3.10.0.md)。

## Agent Skill

使用 Tether 前，让 Agent 阅读 [skills/tether-browser/SKILL.md](skills/tether-browser/SKILL.md)。入口涵盖连接检查、会话批准、页面 ID、写操作序号、不确定结果和清理，并按需引用安装与 SDK 指南；另有[简体中文阅读版](skills/tether-browser/SKILL.zh-CN.md)。

安装器会复制完整 Skill 文件夹并为支持的 Agent 配置 MCP，详见[安装指南](docs/INSTALL.zh-CN.md)。手动安装时，将整个 `skills/tether-browser/` 复制到宿主配置的 Skill 目录，再使用 `$tether-browser`。

## 更新已安装的运行时

已安装的运行时可从 GitHub 官方仓库的 `main` 分支自行更新。更新需要 Git，以及带 npm 的标准 Node.js 安装；更新器会将源码浅克隆到临时目录，运行 `npm install --package-lock=false`，再调用新安装器升级运行时，并保留现有运行时配置。更新由用户手动触发，不会定时运行。

在源码检出目录执行 `node bin/tether.mjs update --runtime "<运行时路径>"`，或在已安装的运行时目录双击 `update.cmd`。也可在那里运行 `node scripts/update.mjs zh-CN`。`--dry-run` 仅检查目标，不联网也不写文件。更新器跟随 `main`，而非 GitHub Releases，因此安装的是 `main` 上最新的已提交内容。

更新后请重新连接已有 MCP 客户端，使其重新读取 Tether 工具定义。`.local/update.lock` 锁文件用于阻止并发更新。如果更新中断，先确认对应进程已停止，再删除遗留锁文件并重试。更新器会在成功或失败后清理临时检出目录和锁文件。

就绪的 runtime 在替换文件前，会把上一份可运行副本（含构建产物和已安装的 Node 模块）保留在 `<runtime>/.rollback`，只保留这一份。`.local` 与 `.venv` 留在原处。若新版本无法使用，执行 `node bin/tether.mjs rollback --runtime "<运行时路径>"`，或双击 runtime 目录中的 `rollback.cmd`。这次换回是临时的：被换下的版本仍留在同一位置，再执行一次回退即回到该版本。下一次升级会替换这份保留副本。

## 状态

仓库包含当前运行时源码，以及有日期的构建、安装、协议和真实 Chrome 验收记录。已记录结果与边界见[验收摘要](prototype/VERIFICATION.zh-CN.md)。现有证据不能证明所有浏览器均兼容，也不能保证整个浏览器 profile 没有外部流量。

MCP 工具说明和初始化、注册、启动器生成提示也支持 `BB_LANGUAGE=en` 或 `BB_LANGUAGE=zh-CN`；配置方法见国际化指南。

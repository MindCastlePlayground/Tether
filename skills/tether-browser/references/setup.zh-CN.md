# 连接设置与故障排查

[English](setup.md)

若存在 `installation.json.runtime`，使用该目录；否则定位实际的 `<checkout>/prototype`。在该 runtime 目录下运行命令；不要复制其他机器的 `.local` 凭据。修改前先检查现有配置和安装。

## 已有安装

MCP 宿主通常通过绝对路径启动 `.local/mcp.exe`。对于接受 `mcpServers` 的宿主，可按如下方式配置：

```json
{
  "mcpServers": {
    "tether": {
      "command": "C:\\path\\to\\Tether\\prototype\\.local\\mcp.exe",
      "env": { "BB_LANGUAGE": "en" }
    }
  }
}
```

替换示例路径。`BB_LANGUAGE` 支持 `en` 和 `zh-CN`；省略时优先使用全局配置的 `language`，再使用系统区域设置。运行 `tether config path` 可查找用户级配置。新版启动器支持 `TETHER_CONFIG_FILE`，优先使用显式 `BB_CLIENT_CONFIG` 或全局配置中的客户端路径，默认加载安装目录的 `.local/agent.json`。新启动器会转发语言变量；旧启动器必须按照 `<checkout>/docs/I18N.md`（或 `I18N.zh-CN.md`）中的说明重新生成。Broker 尚未监听时，MCP 服务会自动拉起；设置 `BB_BROKER_AUTOSTART=0` 可关闭自动拉起，改为手动管理 Broker。

如需自行启动，检查配置的 Broker 是否已在监听（默认环回端口为 18443）。仅当实例未运行时，从原型目录在隐藏窗口中启动：

```powershell
Start-Process -FilePath (Join-Path (Get-Location) '.local\broker.exe') -WindowStyle Hidden
```

如果用户要求保持停止，请设置 `BB_BROKER_AUTOSTART=0` 且不要运行此命令。不要终止其他监听进程，也不要启动重复实例。打开/固定已安装的 Tether 扩展；Native Host 会由扩展启动。安装后或修改扩展源代码后，用户可能需要在 `chrome://extensions` 或 `edge://extensions` 中加载/重新加载扩展。连接后再次检查 `capabilities` 中的 `browserConnected`。

## 全新 Windows 安装

配置支持的 Agent 时，优先使用仓库根目录的安装器，详见[Agent 安装](install.zh-CN.md)。全新安装需要 Windows、Node.js 22+ 和 Python 3.10+；安装器本身会保持 Broker 停止，MCP 服务会在需要时自动拉起（`BB_BROKER_AUTOSTART=0` 可关闭）。下方手动命令仍可用于直接初始化原型或恢复，但不会配置 Agent MCP 项。

要求：Node.js、Windows PowerShell、Python 3.12，以及现有的 Chrome/Edge 浏览器。安装依赖需要访问软件包注册表。需要手动初始化时执行：

```powershell
npm install --package-lock=false
python -m pip install -r python/requirements.txt
python scripts/setup.py
& "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/launchers.ps1
& ./scripts/register.ps1
npm run build
```

在现有浏览器中将 `prototype/extension/` 作为未打包扩展加载。全新安装会生成本机扩展密钥/ID 并更新 `manifest.json`；应使用该机器生成的 ID，而不是 README 中历史遗留的 ID。安装过程会保留现有配置。为兼容注册流程，内部 Native Messaging 标识符仍为 `com.freebird.browser_bridge`。

使用 `doctor --online` 检查连接。默认本机证书有效期为 30 天，Broker 启动或收到新连接时，若证书已到期就用原私钥自动续期，pin 保持有效。局域网和自备证书配置由管理员维护。宿主注册信息保存在当前用户的 Windows 注册表中。现有启动器可执行文件会保留，重新生成前应先停止受影响的进程。

## 诊断故障层级

| 症状 | 检查 / 后续操作 |
| --- | --- |
| MCP 工具列表可用，但浏览器调用失败 | 工具列表是离线元数据。检查 Broker 监听状态，再检查扩展/Native Host 连接。 |
| `browserConnected:false` 或 `host_unavailable` | 检查现有浏览器、已加载/启用的扩展、正确的 Native Host 注册和本地宿主可执行文件。 |
| `browser_not_connected` | MCP 已尝试拉起 Broker 并启动浏览器，等待 15 秒仍未连接。请用户打开浏览器并按消息中的目录启用 Tether 扩展；60 秒内重试会立即失败。 |
| 连接/TLS/固定校验失败 | 检查角色配置、匹配的公有证书、地址和证书有效期。保留 TLS 和固定校验。 |
| 关闭自动批准时状态为 `pending` | 请用户在工具栏中批准；不要调用不存在的审批 RPC。 |
| `not_authorized` | 检查身份、会话生命周期、页面 ID、分组和撤销状态；仅针对预期任务重新获取授权。 |
| `debugger_busy` | 可能有另一个调试器正在控制该标签页。让用户解决冲突。 |
| `outcome_unknown` | 再次写入前检查状态；绝不能假定操作没有发生。 |

运行时默认支持环回连接；LAN 是明确指定的部署选项，不是连接故障的变通方法。不要将服务暴露到网络、修改防火墙/信任设置或在浏览器任务中擅自分发凭据。只有明确要求该部署方式时，才阅读 `<checkout>/prototype/README.md`（或 `README.zh-CN.md`）。

## Broker 保持关闭时的离线检查

```powershell
npm run build
node --test --test-isolation=none --test-reporter=dot test/i18n.test.mjs test/extension.test.mjs
node scripts/brand-preview.mjs
node scripts/i18n-smoke.mjs
```

弹窗预览会启动隔离的无头测试 Chrome，并模拟扩展运行时。i18n 冒烟检查需要现有 `.local/agent.json`，且只启动 MCP stdio 进程来枚举描述。这两者都不能算作浏览器控制的实时验收。完整的 `npm test`、`mcp-smoke.mjs`、`live.mjs` 以及 Native/LAN 检查具有其他副作用；不要将它们用作离线健康检查。

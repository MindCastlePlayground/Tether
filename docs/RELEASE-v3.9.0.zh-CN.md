# Tether 3.9.0

[English](RELEASE-v3.9.0.md) · [项目](../README.zh-CN.md)

## 从脚本上传本地文件

MCP 获得自动批准后，使用相同客户端配置的脚本可以凭 `sessionId` 和 `pageId` 操作已授权页面。Node SDK 的 [`uploadFile`](../skills/tether-browser/references/sdk.zh-CN.md#文件对话框和弹窗) 读取本地文件并分块发送。完整模式的 MCP 和两种 SDK 也可以继续使用 `uploadStart`、`uploadChunk` 和 `uploadFinish`。文件输入框可以隐藏，必须唯一且可用。单个文件上限 16 MiB。

同一会话只保留一个写入方，切换时从 `listTabs({sessionId})` 读取 `nextSeq`。保持原连接在线。原连接断开、释放会话或在扩展中撤销权限都会结束访问。手动批准的会话仅限原连接使用。上传沿用 `fill` 权限，无需开启脚本执行权限。

## 安装与设置

- `install.bat` 会检查包括 `yaml` 在内的安装依赖，缺失时调用 npm 安装。
- 设置页可在本机程序断开后立即重试，并区分程序、配置与扩展 ID 问题。切回页面时保留草稿，没有修改时重读配置。切换扩展语言后，已打开的设置页会同步更新。

按[安装指南](INSTALL.zh-CN.md)同步升级运行时和浏览器扩展，然后重新连接 MCP。

# Tether 3.8.0

[English](RELEASE-v3.8.0.md) · [项目](../README.zh-CN.md)

在完整模式下调用 `reload_extension({extensionId})` 即可重载指定的开发扩展，无需重启浏览器或建立页面会话。Tether 等待目标扩展的新后台实例响应后返回扩展 ID 和版本号。同一目标的并发请求共用一次重载。

## 接入开发扩展

1. [升级 Tether](INSTALL.zh-CN.md) 并重新连接 MCP。从已安装的 Tether 扩展目录复制 `tether-reload.js` 到目标扩展的后台脚本旁。脚本只接受这套 Tether 发出的请求。
2. 在模块型后台脚本顶部加入 `import './tether-reload.js'`。经典脚本使用 `importScripts('./tether-reload.js')`。在浏览器扩展管理页手动重载目标扩展一次。
3. 之后传入目标扩展的 32 位 ID 即可。修改了注入网页的内容脚本时，还需刷新相应网页。详见[接入与错误处理](../skills/tether-browser/references/browser.zh-CN.md#扩展重载)和 [SDK 示例](../skills/tether-browser/references/sdk.zh-CN.md#扩展重载)。

## 使用范围

- 普通浏览器仅支持已接入的扩展。工具会拒绝重载 Tether 自身。完整模式提供 35 个工具，精简模式保留 18 个。
- [信使测试沙箱](../sandbox/README.md)提供同名工具，可直接重载沙箱内已启用的额外解包扩展，无需修改目标代码。

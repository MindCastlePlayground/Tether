# Tether 3.7.0

[English](RELEASE-v3.7.0.md) · [项目](../README.zh-CN.md)

- 默认继续使用文字树。纯文本模型可用 `view:"layout"` 读取控件名称、位置、状态和 ref。宿主与模型均支持图片时，`view:"vision"` 可按需附带视口截图。设置 `TETHER_MCP_IMAGES=off` 可关闭图像。扩展在授权标签的当前视口取图并在本地缩放，保持标签在后台。截图等待上限为 6 秒，超时会明确报告 `image_timeout`。
- 文字树和布局支持用 `match` 数组查找任一词。布局在截断前筛选和排序，`maxChars` 控制返回长度。`locate` 可只传 `name`，也可用 `terms` 要求同一控件名称包含全部词。
- 点击可返回原节点与父级控件的语义状态和样式变化。用 `observe:"target"` 只检查控件状态，跳过自动页面快照。对异步变化仍需核对页面。后台点击与悬停保留可见性、位置稳定性和命中检查，`timing:true` 可分段查看耗时。
- 从扩展的 **Tether → 全局设置** 切换精简模式（18 个工具）或完整模式（34 个工具），调整快照长度、语言、启动选项和文件路径。保存后重连 MCP 即可生效。用 `tether config path` 查看配置文件位置。
- 支持记录点击、填写、按键和悬停操作。用 `trace` 恢复任务，在已授权页面回放可移植步骤，或[导出参数化的 Playwright 脚本](../skills/tether-browser/references/playwright.zh-CN.md)。授权范围见[浏览器指南](../skills/tether-browser/references/browser.zh-CN.md)。
- 控件列表和定位结果可提示遮挡来源。直接点击前确认被模态弹窗、嵌入框架或全屏固定浮层挡住时，返回 `target_obscured`，不发送鼠标输入。
- 修复本机证书文件缺失时的错误提示。Native Host 现在会在启动时报告 `host_config_failed`，方便定位配置问题。
- 版本号统一由[开发与发布](DEVELOPMENT.zh-CN.md)中的命令检查和递增。用 `diagnose` 检查版本号及浏览器实际加载的构建。升级后重新连接已打开的 MCP 客户端，以刷新工具参数和图片能力。

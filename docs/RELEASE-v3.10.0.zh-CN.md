# Tether 3.10.0

[English](RELEASE-v3.10.0.md) · [项目](../README.zh-CN.md)

## 目录上传和图片粘贴

Node SDK 新增 `uploadDirectory` 和 `pasteImage`，见 [Node 示例](../skills/tether-browser/references/sdk.zh-CN.md#目录上传和图片粘贴)。目录上传指定唯一可用的 `input[type=file][webkitdirectory]`，隐藏输入框也可用。选择器也可以指向关联的 `label`，或只含一个目录输入框的组件，例如 `.folder-selector`。相对路径保留根目录名。目录至少包含一个文件，符号链接会被拒绝。最多 128 个文件，每个相对路径最多 512 个字符，单文件最多 16 MiB，总计 32 MiB。

图片可粘贴至指定元素、当前焦点或正文。合成事件冒泡至 document 和 window，通过 `clipboardData.files` 和 `items` 提供图片。系统剪贴板保持不变，`isTrusted` 为 false。即使 `defaultPrevented` 为 true，也需检查应用是否接收图片。

两种方法都返回 `nextSeq`，沿用上传的 `fill` 权限。同一会话只保留一个写入方，保持原 MCP 连接在线。网页若直接调用 `showDirectoryPicker()`，仍需用户在系统窗口选择目录并授权。

## 完整 MCP 和 SDK 调用

完整模式的 MCP 和两种 SDK 使用 `uploadStart`、`uploadChunk` 和 `uploadFinish`。目录内每个文件传 `name:"file.txt"` 和 `relativePath:"root/sub/file.txt"`，完成时传 `mode:"directory"` 和 `selector`。粘贴传单个 `image/*` 文件，完成时传 `mode:"paste"`。省略 `selector` 表示全局粘贴。默认 `mode:"file"` 保持普通上传行为。传输分块大小以返回的 `chunkBytes` 为准。

按[安装指南](INSTALL.zh-CN.md)同步升级运行时和扩展，然后重新连接 MCP。

# Tether 3.10.0

[简体中文](RELEASE-v3.10.0.zh-CN.md) · [Project](../README.md)

## Directory uploads and image paste

The Node SDK adds `uploadDirectory` and `pasteImage`. See the [Node examples](../skills/tether-browser/references/sdk.md#directory-uploads-and-image-paste). Directory uploads target one enabled `input[type=file][webkitdirectory]`, including hidden inputs. The selector can also target the associated `label` or a component such as `.folder-selector` containing a single directory input. Relative paths retain the root folder name. A directory must contain at least one file. Symbolic links are rejected. Limits are 128 files, 512 characters per relative path, 16 MiB per file and 32 MiB total.

Image paste targets a selector or the current focus or document body. The synthetic event bubbles to document and window and exposes `clipboardData.files` and `items`. It leaves the system clipboard unchanged and has `isTrusted:false`. Check the application for acceptance even when `defaultPrevented` is true.

Both methods return `nextSeq` and require the existing upload `fill` permission. Keep one writer per session and the original MCP connection open. If the page calls `showDirectoryPicker()` directly, the user still chooses and authorizes a folder in the native dialog.

## Full MCP and SDK calls

Use `uploadStart`, `uploadChunk` and `uploadFinish` with either SDK or full MCP mode. For directories, include `name:"file.txt"` and `relativePath:"root/sub/file.txt"` for each file, then finish with `mode:"directory"` and `selector`. For paste, send one `image/*` file and finish with `mode:"paste"`. Omit `selector` for global paste. The default `mode:"file"` preserves regular uploads. Use the returned `chunkBytes` for transfer sizing.

Update the runtime and extension together using the [installation guide](INSTALL.md), then reconnect MCP.

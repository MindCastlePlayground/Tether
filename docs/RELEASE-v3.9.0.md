# Tether 3.9.0

[简体中文](RELEASE-v3.9.0.zh-CN.md) · [Project](../README.md)

## Upload local files from a script

After automatic approval, a script using the same client configuration as MCP can work on the granted page with its `sessionId` and `pageId`. The Node SDK's [`uploadFile`](../skills/tether-browser/references/sdk.md#files-dialogs-and-popups) reads the local file and sends chunks. Full MCP mode and both SDKs also support `uploadStart`, `uploadChunk` and `uploadFinish`. Select one enabled file input, including a hidden one. Each file can be up to 16 MiB.

Use one writer at a time. Read `nextSeq` from `listTabs({sessionId})` before switching writers. Keep the original connection open. Closing that connection, releasing the session or revoking it in the extension ends access. Manually approved sessions stay on the original connection. Uploads require `fill` permission and work with script execution disabled.

## Installation and settings

- `install.bat` checks installer dependencies including `yaml` and runs npm when a dependency is missing.
- The settings page can reconnect immediately after a native host disconnect and distinguishes host, configuration and extension ID errors. Returning to the page refreshes saved settings while preserving drafts. Changes to the extension language also update an open settings page.

Follow the [installation guide](INSTALL.md) to update the runtime and browser extension together, then reconnect MCP.

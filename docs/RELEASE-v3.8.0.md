# Tether 3.8.0

[简体中文](RELEASE-v3.8.0.zh-CN.md) · [Project](../README.md)

Call `reload_extension({extensionId})` in the full profile to reload a development extension without restarting the browser or opening a page session. Tether returns the extension ID and version after a new background worker responds. Concurrent requests for the same target share one reload.

## Connect a development extension

1. [Upgrade Tether](INSTALL.md) and reconnect MCP. Copy `tether-reload.js` from the installed Tether extension directory next to the target's background script. The helper accepts requests only from that Tether installation.
2. Add `import './tether-reload.js'` at the top of a module worker or `importScripts('./tether-reload.js')` for a classic worker. Reload the target manually once in the browser's extension manager.
3. For subsequent reloads, pass the target's 32-character ID. If content scripts changed, refresh the affected web pages separately. See [setup and error handling](../skills/tether-browser/references/browser.md#extension-reload) and [SDK examples](../skills/tether-browser/references/sdk.md#extension-reload).

## Availability

- In a regular browser, the tool works with opted-in extensions and rejects Tether itself. The full profile offers 35 tools. The compact profile retains 18.
- The [Messenger test sandbox](../sandbox/README.md) provides a tool of the same name for enabled extra unpacked extensions. It requires no changes to the target's code.

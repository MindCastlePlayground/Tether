# Tether 3.7.0

[简体中文](RELEASE-v3.7.0.zh-CN.md) · [Project](../README.md)

- The text tree stays the default. Text-only models can use `view:"layout"` for control names, positions, states and refs. With an image-capable host and model, request `view:"vision"` for an additional viewport screenshot. Set `TETHER_MCP_IMAGES=off` to disable images. The extension captures the authorized tab’s current viewport and resizes the image locally without activating the tab. Capture waits up to six seconds and reports timeout as `image_timeout`.
- Text and layout accept a `match` array of alternatives. Layout filters and ranks controls before truncation. Use `maxChars` to limit the result. Use `locate` with `name` alone or with `terms` to require every word in the same control label.
- Clicks can report explicit states and changes in style on the original node and its ancestors. Use `observe:"target"` to check control state and skip the automatic page snapshot. Verify asynchronous updates on the page. Background clicks and hovers retain visibility, stability and hit checks. Pass `timing:true` to inspect stage timings.
- Open **Tether → Global settings** in the extension to choose the compact (18 tools) or full (34 tools) profile, set the snapshot length and language, and configure startup and file paths. Reconnect MCP after saving. Use `tether config path` to locate the file.
- Record clicks, fills, key presses and hovers. Resume a task with `trace`, replay its portable steps on an authorized page, or [export a parameterized Playwright script](../skills/tether-browser/references/playwright.md). See the [browser guide](../skills/tether-browser/references/browser.md) for permissions.
- Viewport and locate results can identify what covers a control. A direct click blocked by a confirmed modal, frame or full-screen fixed overlay returns `target_obscured` before sending mouse input.
- The Native Host now reports `host_config_failed` at startup if the configured certificate file is missing.
- Check and increment versions with the commands in [development and releases](DEVELOPMENT.md). Use `diagnose` to check the release and the build loaded in the browser. Reconnect existing MCP clients after upgrading to refresh their tool schemas and image capabilities.

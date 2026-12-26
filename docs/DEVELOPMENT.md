# Development and releases

[简体中文](DEVELOPMENT.zh-CN.md) · [Project](../README.md)

- `main` contains the current release source, installer, documentation and reproducible tests.
- `dev` is the integration branch for the next release. Merge verified changes into `main` when ready to release.
- Both branches are public. Credentials, local runtime state, raw evidence, screenshots from debugging, and temporary installations stay in ignored local directories.
- The npm `files` allowlist defines the installable package. Tests and development scripts remain in Git but are excluded from the installation package.

`prototype/` is the historical name of the active runtime source directory. The installer copies and builds it; it is required for release. Keep this path until an explicit migration updates installer references and existing workflows.

## Release versions

The root `package.json` defines `MAJOR.MINOR.PATCH`. For each delivery, increment the highest affected component and reset all components to its right. Each part is a decimal integer from 0 to 65535 without leading zeros. Exclude `0.0.0`, prerelease suffixes and build suffixes.

| Level | When to use it | From 3.6.4 |
| --- | --- | --- |
| `major` | Removing or changing an existing tool contract, or a major change requiring a coordinated migration | 4.0.0 |
| `minor` | Adding compatible tools, optional parameters or result fields while retaining prior calls | 3.7.0 |
| `patch` | Fixes, performance improvements or dependency maintenance that preserve calls and result semantics | 3.6.5 |

In the source checkout, use `node bin/tether.mjs --version` to print the installer version and `npm run version:check` to check all components. Use `npm run version:bump -- minor` to increment the version, substituting `major` or `patch` as needed. The script checks the root package, runtime package, extension manifest, Broker, installer, sandbox constant and Compose image tag before writing. Resolve any drift first. On a write failure it attempts to restore replaced files and preserves concurrent edits.

Keep the same release number across local rebuilds and retests. The installer appends a UTC timestamp to the extension's `version_name` so the extension can detect a rebuild. Compare releases using the three numeric components. Protocol versions such as JSON-RPC are independent. Reserve `vX.Y.Z` tags for published releases and assign a new version to subsequent changes. The script edits source only. Update release notes and both language editions with the delivery. Installation, tagging and publishing are separate steps.

In `diagnose`, `versionMatch` compares the running Broker and extension versions. `installedBuild` identifies the extension on disk and `extensionBuild` identifies the copy loaded by the browser. When both are available, `buildMatch` reports whether they match. If it is `false`, let active sessions finish so the extension can reload while idle. An older extension without a build identifier yields `null`.

## Building and verification

Playwright is pinned to 1.64.0 for compatibility with the current integration. Dependencies use compatible same-major ranges, and installs use `npm install --package-lock=false` so npm inherits the user's configured registry and enterprise settings. Do not commit either package lock file.

Before merging, run `npm test` and `npm run docs:check` at the root. For runtime changes, also run `npm run build` and `npm test` in `prototype/`; install dependencies with `npm install --package-lock=false` when needed. Validate installation changes using an isolated home and project. Use `--no-register --no-open` when the verification should leave the current browser registration unchanged.

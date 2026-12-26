# 开发与发布

[English](DEVELOPMENT.md) · [项目介绍](../README.zh-CN.md)

- `main` 保存当前可发布的源码、安装器、文档和可复现测试。
- `dev` 用于下一版本的开发集成，验证后再合并到 `main` 发布。
- 两个分支均公开。凭据、本地运行状态、原始验收数据、调试截图和临时安装仅保存在被忽略的本地目录。
- npm 的 `files` 白名单定义可安装发布包。测试及开发脚本保留在 Git 中，不进入安装包。

`prototype/` 是当前运行源码目录的历史名称，安装器会复制并构建它，发布时必须保留。需要改名时，应单独迁移安装器引用和已有使用流程。

## 版本约定

以根目录 `package.json` 为准，使用 `MAJOR.MINOR.PATCH`。一次交付按影响最大的变更选一级递增，右侧各段归零。各段为 0 到 65535 的十进制整数，不带前导零，不用 `0.0.0`、预发布后缀或构建后缀。

| 级别 | 采用条件 | 从 3.6.4 升级 |
| --- | --- | --- |
| `major` | 删除或改变既有工具契约，或需要配套组件一起迁移的重大变更 | 4.0.0 |
| `minor` | 新增兼容工具、可选参数或返回字段，旧调用仍有效 | 3.7.0 |
| `patch` | 修复缺陷、优化性能或维护依赖，调用方式和结果语义不变 | 3.6.5 |

在源码根目录运行 `node bin/tether.mjs --version` 查看当前安装器版本，用 `npm run version:check` 核对组件。用 `npm run version:bump -- minor` 递增版本，按需将 `minor` 换成 `major` 或 `patch`。脚本先检查根包、运行时包、扩展清单、Broker、安装器、沙箱常量和 Compose 镜像标签。任一处不一致时先修正差异。写入失败时尝试恢复已替换的文件，并保留并发编辑。

同一版本在本地反复安装和复测时保留版本号。安装器在扩展的 `version_name` 中附加 UTC 构建时间，供扩展识别重新构建。版本比较使用三段数字。JSON-RPC 等协议版本独立维护。正式发布才使用 `vX.Y.Z` 标签，已发布版本有改动时分配新号。脚本只修改源码，发布说明与中英文文档随交付更新，安装、打标签和发布各自独立执行。

`diagnose` 的 `versionMatch` 比较运行中的 Broker 与扩展版本。`installedBuild` 是安装目录内的构建标识，`extensionBuild` 是浏览器当前加载的标识。两者都可用时，`buildMatch` 表示是否一致。若为 `false`，结束活动会话，让扩展空闲时自动重载。旧扩展缺少标识时返回 `null`。

## 构建和验证

为适配当前集成，Playwright 固定为 1.64.0。依赖使用兼容的同主版本范围。安装使用 `npm install --package-lock=false`，继承用户配置的 registry 与企业 npm 设置。两个目录均不提交 lock 文件。

合并前在根目录运行 `npm test` 和 `npm run docs:check`；运行代码变更还需在 `prototype/` 执行 `npm install --package-lock=false`、构建和测试。安装器改动使用隔离 home 与项目验收；不希望切换当前浏览器注册时，传入 `--no-register --no-open`。

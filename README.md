# Simple Tools

个人开发者命令行工具集，使用 pnpm Workspace 管理依赖，Changesets 管理各包的独立版本与发布记录。

| 工具                                   | npm 包            | 用途                                   |
| -------------------------------------- | ----------------- | -------------------------------------- |
| [wf-dd](packages/delete-dir/README.md) | wf-delete-dir-cli | 按目录名扫描、预览并清理依赖和构建产物 |

参见[工具集路线图](ROADMAP.md)，了解下一步的空间分析、闲置项目识别、缓存管理和统一清理计划。

## 本地开发

使用 Node.js 22.18+ 和根目录 `packageManager` 指定的 pnpm 11.15.1。依赖从 npm 官方仓库安装。

```sh
pnpm install --frozen-lockfile
pnpm run build
node packages/delete-dir/bin/wf-dd --help
node packages/delete-dir/bin/wf-dd . --dry-run
```

| 命令                                   | 检查内容                                                                         |
| -------------------------------------- | -------------------------------------------------------------------------------- |
| `pnpm run check`                       | Biome 和 TypeScript                                                              |
| `pnpm test`                            | 先编译，再运行 Vitest，包含从 CLI 入口启动的集成测试                             |
| `pnpm run bench`                       | 临时生成 100 个项目和 2,000 个文件，预热一次，输出五轮扫描的耗时中位数并检查结果 |
| `pnpm --filter wf-delete-dir-cli pack` | 构建并生成本地 npm 包                                                            |
| `pnpm changeset status --verbose`      | 预览待发版本和对应的变更说明                                                     |

比较性能时请使用相同的机器、运行时和文件系统。基准只统计扫描耗时，CI 不设置跨机器的耗时阈值。测试仅清理临时数据，通过替身模拟系统回收站。

## 增加工具

1. 在 `packages/<tool>` 下添加独立的 `package.json`、源码、测试和 README。内部包设置 `private: true`。
2. 复用根目录 TypeScript 配置，提供 `build`、`typecheck` 脚本。CLI 用 `bin` 注册可执行入口，在 `files` 中明确列出发布内容。内部依赖使用 `workspace:*`。
3. 运行 `pnpm install` 更新锁文件，运行检查和测试，给新工具增加打包验证，并更新顶部工具表。

## 版本与发布

- 修改公开功能时运行 `pnpm changeset`，选择受影响的包和版本级别，用面向用户的语言记录变化。把生成的 `.changeset/*.md` 与源码一起提交。修复用 patch，兼容的新增功能用 minor，破坏兼容的变化用 major。
- PR 由 [CI](.github/workflows/ci.yml) 在 Linux、macOS、Windows 上检查、测试并打包。推送到 `master` 时，[Release](.github/workflows/release.yml) 复用同一组检查，全部通过后由 Changesets 创建或更新版本 PR。
- 审核版本 PR 中的版本号和 CHANGELOG。合并后，若没有待处理的 changeset，工作流会运行 `pnpm run release`，构建并将尚未发布的版本推送到 npm。**该命令会真实发布**。本地日常开发只需查看 status。
- 仅在手动接管版本 PR 时运行 `pnpm run version-packages`，它会消费待发布的说明并修改版本文件。工作流也支持在 `master` 上手动重试。

### 首次启用自动发布

1. 在 GitHub 仓库 Settings → Actions → General 中允许 GitHub Actions 创建 PR。
2. 在 npm 包设置中添加 [Trusted Publisher](https://docs.npmjs.com/trusted-publishers/)，选择 GitHub Actions，填写仓库 `wfsovereign/simple-tool` 和文件名 `release.yml`，允许发布。工作流通过 OIDC 获取短期凭据。仓库迁移后同步修改 npm 设置及包的 repository 信息。
3. 新包若还没有对应的 npm 项目，先由维护者核对包名和归属，完成首次发布并配置可信发布，再交给自动化流程。

[Changesets 使用说明](https://github.com/changesets/changesets) · [Changesets Action v1](https://github.com/changesets/action/tree/maintenance/v1)

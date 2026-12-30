# Space

一个面向开发者的本地磁盘工具，使用 TypeScript、Node.js 和 pnpm Workspace 开发。所有子命令随 **`@wfsovereign/space`** 一起发布，共用 `space` 入口、用户配置和版本号。

| 命令            | 当前源码功能                                         |
| --------------- | ---------------------------------------------------- |
| `space`         | 浏览子目录，连续分析或复核清理，非交互时显示帮助     |
| `space du`      | 只读目录大小排行、空间占比、深度与大小筛选           |
| `space dd`      | 按名称预览和清理目录，默认移入回收站                 |
| `space project` | 按项目查看产物占用、筛选闲置项目并复核清理目录       |
| `space cache`   | 检查 npm、pnpm、Gradle 共享缓存，按需维护 pnpm store |
| `space clean`   | 预览闲置项目的产物，选择并复核后再移入回收站         |

从 1.2.0 起，`space` 支持多目录连续操作，包含 `project`、`cache` 和 `clean`。使用 Node.js 22.18+，运行 `npm install -g @wfsovereign/space@1.2.0 --registry=https://registry.npmjs.org/` 安装。

[使用说明与配置](packages/cli/README.md) · [路线图](ROADMAP.md) · [变更记录](packages/cli/CHANGELOG.md)

## 从源码运行

使用 Node.js 22.18+ 和 pnpm 11.15.1。在仓库根目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm run build
node packages/cli/bin/space --help
node packages/cli/bin/space
node packages/cli/bin/space du . --depth 2 --top 10
node packages/cli/bin/space dd . --dry-run
node packages/cli/bin/space project .
node packages/cli/bin/space project list . --json
node packages/cli/bin/space cache list
node packages/cli/bin/space clean . --idle 90d --dry-run
```

发布前可使用本地压缩包安装。若 `space` 已指向其他程序，先确认命令归属，避免覆盖。使用非官方 npm 镜像时可针对本次安装指定官方源。

```sh
sandbox=$(mktemp -d)
pnpm --filter @wfsovereign/space pack --pack-destination "$sandbox"
npm install -g "$sandbox"/wfsovereign-space-*.tgz --registry=https://registry.npmjs.org/
```

旧版 `wf-delete-dir-cli@2.0.0` 继续提供 `wf-dd`，无需卸载。新包只注册 `space`。[旧版变更记录](docs/wf-delete-dir-cli-CHANGELOG.md)已单独保留。

## 开发与验证

- [session.ts](packages/cli/src/session.ts) 串联目录选择、操作和结果页。[browser.ts](packages/cli/src/browser.ts) 按层读取目录，[navigation.ts](packages/cli/src/navigation.ts) 保存路径并复核目录身份。
- [cli.ts](packages/cli/src/cli.ts) 注册子命令，按需加载实现。新功能优先放入 `packages/cli/src`，通过 TypeScript 编译为 ESM。仅在出现独立复用需求时增加内部包，保持对外发布单包。
- [walk.ts](packages/cli/src/walk.ts) 负责流式遍历和自底向上统计。[du.ts](packages/cli/src/du.ts) 提供只读分析。[dd.ts](packages/cli/src/dd.ts) 负责发现、确认和执行。清理保护集中在 [safety.ts](packages/cli/src/safety.ts)。
- [project.ts](packages/cli/src/project.ts) 提供工作区和活动证据。[cache.ts](packages/cli/src/cache.ts) 负责只读检查和专用维护。[clean.ts](packages/cli/src/clean.ts) 生成、复核并执行计划。
- `pnpm run check` 执行 Biome 和 TypeScript 检查。`pnpm test` 构建后运行 Vitest。真实删除仅使用临时数据，单元测试用替身模拟回收站。
- `pnpm run bench` 测量启动、2,000 文件的进程内扫描和完整 du 命令。`pnpm run bench --large` 额外创建两组各 10 万个空文件，依次测试分散和集中场景。每组预热一次，记录五轮中位数，CLI 同时记录峰值 RSS。仅在同机同条件下比较。

## 发布

初始版本为 `@wfsovereign/space@1.0.0`。后续公开改动运行 `pnpm changeset`，选择这个包并编写用户可读的说明。用 `pnpm changeset status --verbose` 预览计划。各子命令不单独发版。

[CI](.github/workflows/ci.yml) 在 Linux、macOS 和 Windows 上检查、测试、打包并验证独立安装。Linux 额外使用隔离的回收站测试。[Release](.github/workflows/release.yml) 在推送到 `master` 后复用 CI，再由 Changesets 创建版本 PR，或在没有待处理说明时调用 `pnpm run release` 发布尚未上线的版本。该命令会真实发布。

首次发包前核对账号作用域和公开访问权限。自动发布需在 GitHub 允许 Actions 创建 PR，并为新包单独配置 [npm Trusted Publisher](https://docs.npmjs.com/trusted-publishers/)，仓库为 `wfsovereign/simple-tool`，文件名为 `release.yml`。旧包设置不会自动迁移。

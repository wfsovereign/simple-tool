# Space

使用一个命令分析项目目录的空间占用，预览并清理可重建的目录。需要 Node.js 22.18 或更高版本。

```sh
npm install -g @wfsovereign/space
space --version
space du ~/code --depth 1 --top 10
space dd ~/code --dry-run
```

在终端直接运行 `space` 可选择分析当前目录、清理指定目录、查看项目、检查缓存或预览统一清理计划。每次操作结束后，结果保留在终端，主菜单会再次显示。选择「退出」或按 Ctrl+C 结束会话。直接运行 `space du`、`space project list` 等单次查询时，输出结果后退出。非交互环境下不带参数只显示帮助。运行 `space help du` 或 `space help dd` 查看选项。

如果已经安装提供 `space` 的其他程序，例如 `space-cli`，请避免强制覆盖。可以在项目内安装 `@wfsovereign/space`，使用 `./node_modules/.bin/space du .` 明确指定入口。旧包 `wf-delete-dir-cli` 的入口是 `wf-dd`，可以并存。将原命令开头的 `wf-dd` 换成 `space dd` 即可迁移。

## space du · 只读分析

```sh
space du ~/code --depth 2 --top 10 --min-size 100MB
space du . --json
```

默认显示当前目录的第一层子目录，按逻辑字节数从大到小排列，同大小按路径排列。只读分析包含隐藏内容、`src` 和 `dist`。不跟随符号链接，不跨设备。

| 参数              | 行为                                                                 |
| ----------------- | -------------------------------------------------------------------- |
| `--depth N`       | 显示第 1 至 N 层，默认 1。每个目录的大小都包含更深层的内容           |
| `--top N`         | 在所有展示层级中取最大的 N 个目录，默认不限。N 和 depth 都要求正整数 |
| `--min-size SIZE` | 过滤较小的行，支持 B、KB 到 TB、KiB 到 TiB                           |
| `--json`          | 输出一个 JSON 对象，含报告版本、绝对路径、字节数、占比、完整性和错误 |

**如何读排行**。根目录直属文件计入总量，不单独列行。筛选不会改变总量和占比分母。多层展示时父行已经包含子行，不要直接累加。普通文件按逻辑大小统计，多个硬链接可能重复计数。磁盘实际占用和可回收空间可能不同。

读取失败时会显示已统计的字节数和 `partial` 标记，相关祖先目录同样标记为不完整。占比使用已统计的总量计算。JSON 中 `complete` 表示完整性，`matched` 是截取前的目录数量，`items` 是实际显示的行，`percent` 以百分数表示。

## space dd · 目录清理

```sh
space dd ~/code --target node_modules,dist,build --exclude vendor,fixtures --dry-run
space dd ~/code --older-than 90d --min-size 500MB --sort mtime --json
space dd ~/code
```

交互模式下输入目标和排除目录名，使用上下键移动，空格切换，A 全选或清空，回车复核绝对路径和总大小。默认不勾选，最后一次确认默认为否。Ctrl+C 取消提示。

| 参数            | 行为                                                                                                                                           |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `-t, --target`  | 默认 `node_modules`。区分大小写，按名称精确匹配。逗号分隔，去重并忽略空项，不接受路径或通配符                                                  |
| `-e, --exclude` | 默认跳过 `.git,.idea,.gradle,coverage,test,tests,src,dist`。指定列表后替换默认值，传空字符串可清空。显式排除优先于目标，显式目标可覆盖默认排除 |
| `--older-than`  | 按目录及其内容的最新修改时间筛选，支持 h、d、w。日期以 UTC 展示                                                                                |
| `--min-size`    | 最小逻辑大小，单位同 du                                                                                                                        |
| `--sort`        | `size` 从大到小（默认），`mtime` 从旧到新，`name` 按路径                                                                                       |
| `--dry-run`     | 只预览，不能与 `--yes` 同用                                                                                                                    |
| `--json`        | 输出一个 JSON 对象，默认仅预览                                                                                                                 |
| `-y, --yes`     | 跳过选择和确认，处理全部匹配项。非交互清理必须指定                                                                                             |
| `--permanent`   | 永久删除，仍需确认或显式传入 `--yes`                                                                                                           |

**清理边界**

- 禁止从文件系统根目录、用户主目录及其上级、受保护的系统目录或符号链接根目录执行清理。跳过其他设备、符号链接和未明确指定的隐藏目录。
- 排除规则只影响寻找目标的过程。命中后**整个目录**都将被处理，包括隐藏文件、内部链接本身和排除列表中的同名子目录。嵌套目标只处理一次。
- 每次执行会重新扫描，读取不完整的候选被跳过，其他候选可继续处理。执行前复核目录路径、设备、身份和变更时间。检查与执行并非原子操作，请在可信且停止写入的项目中使用。
- 默认移入回收站，失败时不会回退到永久删除。通常要清空回收站才会释放空间。报告中的 `processedBytes` 表示已处理的逻辑字节数。

## space project · 项目空间分析

```sh
space project ~/code
space project ~/code --days 60
space project list ~/code --json
space project idle ~/code --days 90 --sort size
```

在 `space` 主菜单选择「项目空间分析」查看当前目录，或运行 `space project ~/code` 指定其他目录。交互分析默认按产物占用降序排列。非交互终端、`--json`、`project list` 和 `project idle` 都只输出一次报告。`list` 与 `idle` 默认按路径排列，可用 `--sort size` 改为按大小排序。

**如何读表**。「最近活动」取最近提交与源码修改中较晚的时间。「产物占用」统计识别到的依赖与构建目录。「可清理」只统计通过检查的闲置项目产物，横线表示没有候选。两项都按逻辑大小计算。查看整个项目大小请用 `space du`。

- 「查看闲置项目」只保留已达到闲置天数且工作区干净的项目。可切换回全部项目。项目较多时可翻页。
- 「查看项目详情」列出完整路径、状态原因、提交和源码时间、子模块，以及每个产物的大小和保留或清理建议。
- 「选择项目清理」仅列出有候选目录的闲置项目。空格勾选项目，回车复核所有待处理目录的绝对路径，默认拒绝。确认后沿用 `space clean` 的重新扫描、变化检查和回收站保护，随后刷新列表。不会选择项目根目录或维护共享缓存。
- 「修改闲置天数」接受正整数，仅对本次会话生效，修改后重新扫描。「重新扫描」可手动更新结果。

**判断依据**

- 按扫描范围内的 Git 根、`package.json`、`pnpm-workspace.yaml` 和 Gradle 构建或设置文件识别项目。嵌套模块归入外层工作区，独立的 Git 仓库单独列出。扫描子包时不会向扫描根之外寻找仓库。
- 默认阈值为 90 天，`--days` 接受正整数。只读查询本机 Git。工作区有未提交改动时标记为 `dirty`。无 Git、没有提交或源码时间、证据读取失败时标记为 `unknown`。两种状态均不提供清理候选。
- 工作区干净时，最近提交和源码文件修改时间均早于阈值才算 `idle`，否则为 `active`。源码时间取普通文件的最新修改时间，跳过依赖、构建产物和常见工具缓存。刚检出的文件或其他近期写入的普通文件也可能使项目显示为活跃。
- JSON 沿用已有的 `bytes` 口径，闲置项目仅计入符合清理条件的产物。字段 `modules` 保留子模块，`commitMs`、`sourceMs` 为毫秒时间戳，`dirty` 和 `reason` 给出状态依据，`candidates` 仅列出满足条件的产物目录。仅在可信的本地仓库中运行。

## space cache · 共享缓存

```sh
space cache list --json
space cache inspect pnpm
space cache prune pnpm --dry-run
space cache prune pnpm --apply
```

检查用户级缓存，显示位置、来源、状态和逻辑大小。探测使用用户主目录作为工具工作目录，不加载被扫描项目的包装脚本。检查范围如下。

| 工具   | 定位方式                                                                                                              | 维护范围                          |
| ------ | --------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| npm    | `npm_config_cache`、用户 `.npmrc` 的 `cache` 或平台默认位置，检查 `_cacache`                                          | 只读                              |
| pnpm   | 根据 pnpm 9、10、11 的用户级 `store-dir`、`PNPM_HOME`、`XDG_DATA_HOME` 或平台默认位置定位版本目录，检查文件和索引布局 | 单独确认后调用 `pnpm store prune` |
| Gradle | `GRADLE_USER_HOME/caches` 或 `~/.gradle/caches`，检查 `modules-2`，无需启动 Gradle                                    | 只读                              |

`missing`、`unknown`、`busy`、`error` 分别表示工具或目录缺失、无法确认归属、检测到占用标记、扫描出错。检测到锁或无法核实范围时拒绝维护。占用检测只能识别已知标记，请先停止安装、构建和其他缓存写入。

**共享操作不可通过回收站恢复。** `prune` 默认只预览。传入 `--apply` 并确认后，再次检查版本、目录身份及实际 store 路径，调用 pnpm 清理未引用包和共享元数据。多个项目可能需要重新下载依赖。失败时保留原始错误，不执行强制清理。缓存总大小不能用于推算释放量。

## space clean · 统一清理

```sh
space clean ~/code --idle 90d --dry-run --json
space clean ~/code --idle 90d --apply
space clean ~/code --idle 90d --cache pnpm --apply
```

1. 默认预览。只考虑闲置工作区内由 Git 整体忽略的 Node.js 模块直属 `node_modules`、`dist` 和 Gradle 模块直属 `build`。排除含已跟踪文件、嵌套版本库或已知共享缓存标记的目录。项目根和 `du` 排行不会成为候选。**请确认这些目录里没有手工保存的文件，选中后会处理整个目录。**
2. 相同路径合并并保留来源，父子目录不能同时选择。默认不包含共享缓存。只有显式指定 `--cache pnpm` 才加入单独确认的维护操作，重叠目录让位于该操作。
3. `--apply` 要求交互终端，与 `--json`、`--dry-run` 互斥。空格勾选，回车复核，确认默认为否。执行前重新扫描并检查项目状态、目录身份、大小和时间。复核失败的项目跳过并报告，其他项目继续。目录只移入回收站。复核和操作之间仍有时间窗口，请在项目停止写入后执行。
4. `candidateBytes` 是去重后的候选目录逻辑大小，`processedBytes` 是成功移入回收站的逻辑大小。实际释放量无法核实时 `freedBytes` 为 `null`。

## 统一配置

默认读取 `~/.config/space/config.json`，设置了 `XDG_CONFIG_HOME` 时使用其下的 `space/config.json`。`du`、`dd`、`project`、`clean` 接受 `--config <文件>`，显式文件会替代默认文件。命令行选项优先。

```json
{
  "project": { "days": 90, "sort": "size" },
  "clean": { "idle": "90d" },
  "du": { "depth": 2, "top": 10, "minSize": "1MB" },
  "dd": {
    "target": "node_modules,build",
    "exclude": "src,tests,vendor",
    "minSize": "500MB",
    "olderThan": "90d",
    "sort": "size"
  }
}
```

所有字段可选。只允许设置筛选和展示参数。配置不能启用自动确认或永久删除。使用 `--yes` 前请用同样参数加 `--dry-run` 替代 `--yes` 检查实际范围。`space dd --config` 也能读取旧版的扁平 JSON 配置。

## 脚本调用

接受路径的命令省略路径时使用当前目录。JSON 模式不打印进度。正常完成、无匹配或拒绝确认返回 0。无效参数、读取不全或执行失败返回 1，可能有部分目录已处理。提示阶段被中断返回 130。参数或配置有误时 JSON 对象含 `error` 字段。
